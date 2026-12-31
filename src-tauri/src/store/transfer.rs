use super::*;
use crate::{media, model::Attachment};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::File,
    io::{self, Read, Seek, SeekFrom, Write},
    path::Path,
};
use unicode_normalization::UnicodeNormalization;
use zip::{write::SimpleFileOptions, ZipArchive, ZipReadOptions, ZipWriter};

const MIB: u64 = 1024 * 1024;
const TOTAL: u64 = 256 * MIB;
// A separate, non-expanding profile. The comment only selects a parser,
// never establishes trust. Compressed inputs retain their original budgets.
const PAGED: &str = "plumb-stored-v2";
const SEAL: &str = "plumb.sha256";
const PROFILE: &str = "plumb-stored-v1";
const STORED_TOTAL: u64 = 64 * 1024 * MIB;
const COUNT: usize = 32_000;
const NOTE_BYTES: u64 = 16 * MIB;
const TEXT_BYTES: u64 = 96 * MIB;
const MIN_MEDIA_BYTES: u64 = 20;
const INDEX_BYTES: u64 = 16 * MIB;
const TEXT: u64 = MIB / 2;
const MANIFEST: &str = "plumb.json";
const PREFIX: &str = ".note-import-";

fn invalid<T>(_: T) -> Error {
    Error::Invalid
}

// Reserve room for decoded Markdown, parser projections and the editor.
// Charge only metadata and text against RAM, never the streamed media bytes.
#[cfg(windows)]
pub(crate) fn memory_budget() -> u64 {
    #[repr(C)]
    struct Status {
        length: u32,
        load: u32,
        total: u64,
        available: u64,
        rest: [u64; 5],
    }
    extern "system" {
        fn GlobalMemoryStatusEx(status: *mut Status) -> i32;
    }
    let mut status = Status {
        length: std::mem::size_of::<Status>() as u32,
        load: 0,
        total: 0,
        available: 0,
        rest: [0; 5],
    };
    // SAFETY: a writable MEMORYSTATUSEX with the required length, valid for this call.
    if unsafe { GlobalMemoryStatusEx(&mut status) } != 0 {
        status.available / 8
    } else {
        TEXT_BYTES
    }
}
#[cfg(target_os = "macos")]
pub(crate) fn memory_budget() -> u64 {
    use std::ffi::{c_char, c_void};
    extern "C" {
        fn sysctlbyname(
            name: *const c_char,
            old: *mut c_void,
            len: *mut usize,
            new: *mut c_void,
            size: usize,
        ) -> i32;
    }
    let mut bytes = 0u64;
    let mut len = std::mem::size_of::<u64>();
    // SAFETY: read-only query with an eight-byte output buffer and its exact size.
    let result = unsafe {
        sysctlbyname(
            c"hw.memsize".as_ptr(),
            std::ptr::addr_of_mut!(bytes).cast(),
            &mut len,
            std::ptr::null_mut(),
            0,
        )
    };
    if result == 0 && len == 8 {
        bytes / 16
    } else {
        TEXT_BYTES
    }
}
#[cfg(not(any(windows, target_os = "macos")))]
pub(crate) fn memory_budget() -> u64 {
    fs::read_to_string("/proc/meminfo")
        .ok()
        .and_then(|s| {
            s.lines().find_map(|line| {
                line.strip_prefix("MemAvailable:")?
                    .split_whitespace()
                    .next()?
                    .parse::<u64>()
                    .ok()
            })
        })
        .map_or(TEXT_BYTES, |k| k * 128)
}

fn index_page(path: &str) -> bool {
    path == MANIFEST
        || path
            .strip_prefix("plumb/")
            .and_then(|s| s.strip_suffix(".json"))
            .is_some_and(|s| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit()))
}

fn seal_entry(hash: &mut Sha256, path: &str, size: u64, digest: &str) {
    hash.update((path.len() as u64).to_le_bytes());
    hash.update(path.as_bytes());
    hash.update(size.to_le_bytes());
    hash.update(digest.as_bytes());
}

#[derive(Default)]
struct Budget {
    stored: bool,
    paged: bool,
    remaining: u64,
    names: HashSet<String>,
    bytes: u64,
    text: u64,
}
impl Budget {
    // Use the physical ZIP32/ZIP64 footer for both the untrusted input and
    // the closed private output, before allocation or publication respectively.
    fn directory(&mut self, file: &mut File) -> Result<(u64, u64)> {
        let size = file.metadata()?.len();

        // Bound the central directory before the library allocates its index.
        file.seek(SeekFrom::Start(size.saturating_sub(65557)))?;
        let mut tail = Vec::new();
        Read::by_ref(file).take(65558).read_to_end(&mut tail)?;
        let offset = tail
            .windows(4)
            .rposition(|b| b == b"PK\x05\x06")
            .ok_or(Error::Invalid)?;
        let end = tail.get(offset..offset + 22).ok_or(Error::Invalid)?;
        let count = u16::from_le_bytes([end[10], end[11]]);
        let comment = u16::from_le_bytes([end[20], end[21]]) as usize;
        if offset + 22 + comment != tail.len() || end[4..8] != [0; 4] || end[8..10] != end[10..12] {
            return Err(Error::Invalid);
        }
        let paged = tail[offset + 22..] == *PAGED.as_bytes();
        let stored = paged || tail[offset + 22..] == *PROFILE.as_bytes();
        self.paged = paged;
        let mut actual = u64::from(count);
        self.stored = stored;
        let length = u32::from_le_bytes(end[12..16].try_into().map_err(invalid)?);
        if (!stored && (size > TOTAL || count > 1000 || u64::from(length) > 4 * MIB))
            || (!paged && (size > STORED_TOTAL || usize::from(count) > COUNT))
        {
            return Err(Error::TooLarge);
        }
        // Accept just the fixed single-disk ZIP64 footer our writer produces.
        // Validate the real central-directory size before ZipArchive allocates.
        let locator = offset >= 20 && &tail[offset - 20..offset - 16] == b"PK\x06\x07";
        let mut directory_size = u64::from(length);
        let mut start = u64::from(u32::from_le_bytes(end[16..20].try_into().map_err(invalid)?));
        if locator {
            if !stored || offset < 76 || length != u32::MAX {
                return Err(Error::Invalid);
            }
            let footer = &tail[offset - 76..offset];
            let field = |i: usize| u64::from_le_bytes(footer[i..i + 8].try_into().unwrap());
            let position = size - tail.len() as u64 + offset as u64 - 76;
            directory_size = field(40);
            if paged {
                actual = field(32);
                if actual.min(u16::MAX as u64) != u64::from(count)
                    || start != field(48).min(u32::MAX as u64)
                {
                    return Err(Error::Invalid);
                }
                start = field(48);
            }
            if &footer[..4] != b"PK\x06\x06"
                || field(4) != 44
                || field(16) != 0
                || field(24) != actual
                || field(32) != actual
                || (!paged && field(40) > 40 * MIB)
                || field(48).checked_add(field(40)) != Some(position)
                || &footer[56..64] != b"PK\x06\x07\0\0\0\0"
                || field(64) != position
                || footer[72..] != [1, 0, 0, 0]
            {
                return Err(Error::Invalid);
            }
        } else if !paged && u64::from(length) > 40 * MIB {
            return Err(Error::TooLarge);
        }
        if paged {
            // Validate physical bounds before permitting the ZIP reader to allocate.
            let position = size - tail.len() as u64 + offset as u64 - if locator { 76 } else { 0 };
            if actual < 2
                || actual > directory_size / 46
                || directory_size > actual.saturating_mul(1152)
                || start.checked_add(directory_size) != Some(position)
                || start < actual.saturating_mul(30)
            {
                return Err(Error::Invalid);
            }
            self.remaining = self
                .remaining
                .checked_sub(directory_size)
                .and_then(|n| n.checked_sub(actual.saturating_mul(1024)))
                .ok_or(Error::TooLarge)?;
        }
        self.check_peak()?;
        Ok((actual, start))
    }

    fn check_peak(&self) -> Result<()> {
        if self.text > self.remaining {
            return Err(Error::TooLarge);
        }
        Ok(())
    }

    // Pages stay resident, bodies do not. Charge the largest Markdown even
    // when it precedes the final index page.
    fn document(&mut self, size: u64, manifest: bool) -> Result<()> {
        if !self.paged || manifest {
            self.note(size)?;
        } else {
            self.text = self.text.max(size);
        }
        if self.paged {
            self.check_peak()?;
        }
        Ok(())
    }

    fn admit(&mut self, path: &str, size: u64) -> Result<()> {
        let parts = path.split('/').collect::<Vec<_>>();
        if path.len() > 1024
            || parts.len() > 65
            || parts.iter().any(|part| {
                let base = part
                    .split('.')
                    .next()
                    .unwrap_or("")
                    .trim_end()
                    .to_uppercase();
                part.is_empty()
                    || part.len() > 255
                    || part.ends_with(['.', ' '])
                    || part
                        .chars()
                        .any(|c| c.is_control() || r#"<>:"\|?*"#.contains(c))
                    || matches!(
                        base.as_str(),
                        "CON" | "NUL" | "PRN" | "AUX" | "CONIN$" | "CONOUT$"
                    )
                    || (base.starts_with("COM") || base.starts_with("LPT"))
                        && base.chars().count() == 4
                        && base
                            .ends_with(['1', '2', '3', '4', '5', '6', '7', '8', '9', '¹', '²', '³'])
            })
            || !self
                .names
                .insert(path.nfc().collect::<String>().to_uppercase())
        {
            return Err(Error::Invalid);
        }
        if self.paged {
            self.bytes = self.bytes.checked_add(size).ok_or(Error::TooLarge)?;
            return Ok(());
        }
        let (entries, total) = if self.stored {
            (COUNT, STORED_TOTAL)
        } else {
            (1000, TOTAL)
        };
        if self.names.len() > entries || size > total - self.bytes {
            return Err(Error::TooLarge);
        }
        self.bytes += size;
        Ok(())
    }
    fn note(&mut self, size: u64) -> Result<()> {
        if self.paged {
            self.remaining = self.remaining.checked_sub(size).ok_or(Error::TooLarge)?;
            return Ok(());
        }
        let (each, total) = if self.stored {
            (NOTE_BYTES, TEXT_BYTES)
        } else {
            (TEXT, 16 * MIB)
        };
        if size > each || self.text + size > total {
            return Err(Error::TooLarge);
        }
        self.text += size;
        Ok(())
    }
}

#[derive(Clone)]
pub(crate) struct Progress {
    state: std::sync::Arc<ProgressState>,
    pub limit: u64,
}
impl Default for Progress {
    fn default() -> Self {
        Self {
            state: Default::default(),
            limit: memory_budget(),
        }
    }
}
#[derive(Default)]
struct ProgressState {
    cancelled: std::sync::atomic::AtomicBool,
    bytes: std::sync::atomic::AtomicU64,
}
impl Progress {
    pub fn cancel(&self) {
        self.state
            .cancelled
            .store(true, std::sync::atomic::Ordering::Relaxed)
    }
    pub fn bytes(&self) -> u64 {
        self.state.bytes.load(std::sync::atomic::Ordering::Relaxed)
    }
    pub fn check(&self) -> Result<()> {
        if self
            .state
            .cancelled
            .load(std::sync::atomic::Ordering::Relaxed)
        {
            Err(Error::Conflict)
        } else {
            Ok(())
        }
    }
    fn copy(&self, mut input: impl Read, mut out: impl Write) -> Result<(u64, String)> {
        let mut hash = Sha256::new();
        let mut buffer = vec![0; 128 * 1024];
        let mut total = 0;
        loop {
            self.check()?;
            let n = input.read(&mut buffer)?;
            if n == 0 {
                return Ok((total, media::digest_hex(hash)?));
            }
            hash.update(&buffer[..n]);
            out.write_all(&buffer[..n])?;
            total += n as u64;
            self.state
                .bytes
                .fetch_add(n as u64, std::sync::atomic::Ordering::Relaxed);
        }
    }
}

// The catalogue needs all identities for link resolution. Bodies stay in an
// anonymous file. Offsets refer only to this operation's immutable UTF-8 data.
#[derive(Clone, Copy, serde::Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Body {
    pub offset: u64,
    pub length: u64,
}
impl Body {
    fn append(file: &mut File, text: &str) -> Result<Self> {
        let offset = file.stream_position()?;
        file.write_all(text.as_bytes())?;
        Ok(Self {
            offset,
            length: text.len() as u64,
        })
    }
    pub fn load(self, file: &mut File, limit: u64) -> Result<String> {
        if self.length > limit {
            return Err(Error::TooLarge);
        }
        if self.offset.checked_add(self.length).ok_or(Error::Invalid)? > file.metadata()?.len() {
            return Err(Error::Invalid);
        }
        file.seek(SeekFrom::Start(self.offset))?;
        let mut text = String::new();
        file.take(self.length).read_to_string(&mut text)?;
        if text.len() as u64 != self.length {
            return Err(Error::File);
        }
        Ok(text)
    }
}

pub(crate) struct Stage {
    pub bodies: File,
    progress: Progress,
    folder: tempfile::TempDir,
    assets: HashMap<String, (Attachment, String)>,
    pub operation: String,
    entries: Vec<Value>,
    budget: Budget,
    archive: bool,
    seal: Sha256,
}
pub(crate) fn staging_folder(root: &Path, operation: &str) -> Result<tempfile::TempDir> {
    valid_id(operation)?;
    Ok(tempfile::Builder::new()
        .prefix(&format!("{PREFIX}{operation}"))
        .rand_bytes(0)
        .tempdir_in(root)?)
}

impl Stage {
    #[cfg(test)]
    pub fn prepare(root: &Path, paths: Vec<PathBuf>) -> Result<Self> {
        Self::prepare_with(root, paths, Progress::default())
    }
    pub fn prepare_with(root: &Path, paths: Vec<PathBuf>, progress: Progress) -> Result<Self> {
        let operation = Uuid::new_v4().to_string();
        let folder = staging_folder(root, &operation)?;
        let mut stage = Self {
            bodies: tempfile::tempfile_in(root)?,
            folder,
            budget: Budget {
                remaining: progress.limit,
                ..Budget::default()
            },
            progress,
            assets: HashMap::new(),
            operation,
            entries: vec![],
            archive: false,
            seal: Sha256::new(),
        };
        for path in &paths {
            if path.is_dir() {
                if paths.len() != 1 {
                    return Err(Error::Invalid);
                }
                media::directory(path)?;
                stage.walk(path, "")?;
            } else if path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("zip"))
            {
                if paths.len() != 1 {
                    return Err(Error::Invalid);
                }
                stage.archive = true;
                stage.zip(media::regular_file(path)?)?;
            } else {
                stage.file(
                    path,
                    path.file_name()
                        .and_then(|f| f.to_str())
                        .ok_or(Error::Invalid)?,
                )?;
            }
        }
        Ok(stage)
    }
    pub fn image(&self, id: &str, offset: u64, length: usize) -> Result<Vec<u8>> {
        let (asset, _) = self
            .assets
            .get(id)
            .filter(|(a, _)| a.kind == "image" && offset < a.size)
            .ok_or(Error::Missing)?;
        let path = self.folder.path().join(&asset.filename);
        // The entire staged digest is checked after linking, before commit.
        let mut file = media::regular_file(&path)?;
        file.seek(SeekFrom::Start(offset))?;
        let mut bytes = vec![0; (asset.size - offset).min(length as u64) as usize];
        file.read_exact(&mut bytes)?;
        Ok(bytes)
    }
    pub fn write_preview(&mut self, out: &mut impl Write) -> Result<()> {
        writeln!(
            out,
            "{}",
            json!({"operation":self.operation,"archive":self.archive,"paged":self.budget.paged})
        )?;
        for entry in self.entries.drain(..) {
            self.progress.check()?;
            serde_json::to_writer(&mut *out, &entry).map_err(|_| Error::File)?;
            out.write_all(b"\n")?;
        }
        Ok(())
    }
    #[cfg(test)]
    pub fn preview(&mut self) -> Value {
        let mut result = json!({"operation":self.operation,"archive":self.archive});
        result["entries"] = Value::Array(std::mem::take(&mut self.entries));
        result
    }
    fn walk(&mut self, root: &Path, prefix: &str) -> Result<()> {
        for entry in fs::read_dir(root)? {
            let entry = entry?;
            let path = entry.path();
            if path == self.folder.path() {
                continue;
            }
            let relative = format!(
                "{prefix}{}",
                entry.file_name().to_str().ok_or(Error::Invalid)?
            );
            if entry.file_type()?.is_dir() {
                media::directory(&path)?;
                self.budget.admit(&relative, 0)?;
                self.walk(&path, &format!("{relative}/"))?;
            } else {
                self.file(&path, &relative)?
            }
        }
        Ok(())
    }
    fn file(&mut self, path: &Path, relative: &str) -> Result<()> {
        let file = media::regular_file(path)?;
        self.read(relative, file.metadata()?.len(), file)
    }
    fn zip(&mut self, mut file: File) -> Result<()> {
        let (actual, start) = self.budget.directory(&mut file)?;
        let (stored, paged) = (self.budget.stored, self.budget.paged);
        file.rewind()?;
        let mut zip = ZipArchive::new(file).map_err(invalid)?;
        if zip.len() as u64 != actual
            || zip.has_duplicate_names()
            || zip.has_overlapping_entries().map_err(invalid)?
        {
            return Err(Error::Invalid);
        }
        for index in 0..zip.len() {
            self.progress.check()?;
            let mut item = zip
                .by_index_with_options(
                    index,
                    ZipReadOptions::new().enforce_header_consistency(true),
                )
                .map_err(invalid)?;
            let path = item.name().map_err(invalid)?.into_owned();
            if stored
                && (item.compression() != zip::CompressionMethod::Stored
                    || item.size() != item.compressed_size()
                    || item.is_dir())
            {
                return Err(Error::Invalid);
            }
            if item.encrypted()
                || item.is_symlink()
                || item.name_raw() != path.as_bytes()
                || !matches!(
                    item.unix_mode().unwrap_or(0) & 0o170000,
                    0 | 0o040000 | 0o100000
                )
            {
                return Err(Error::Invalid);
            }
            if paged && item.size() > start.saturating_sub(self.budget.bytes) {
                return Err(Error::Invalid);
            }
            if !paged && (path == SEAL || path != MANIFEST && index_page(&path)) {
                return Err(Error::Invalid);
            }
            if paged && index + 1 == actual as usize {
                if path != SEAL || item.size() != 64 {
                    return Err(Error::Invalid);
                }
                let mut expected = String::new();
                item.take(65).read_to_string(&mut expected)?;
                if expected != media::digest_hex(std::mem::take(&mut self.seal))? {
                    return Err(Error::Invalid);
                }
                continue;
            }
            if paged
                && !(index_page(&path)
                    || path.ends_with(".md")
                    || path.starts_with("files/")
                    || path.starts_with("images/")
                    || path.starts_with("audio/"))
            {
                return Err(Error::Invalid);
            }
            if item.is_dir() {
                self.budget
                    .admit(path.strip_suffix('/').ok_or(Error::Invalid)?, 0)?;
                if item.size() != 0 || item.read(&mut [0])? != 0 {
                    return Err(Error::Invalid);
                }
            } else {
                self.read(&path, item.size(), item)?
            }
        }
        if stored
            && !self
                .entries
                .iter()
                .any(|e| e["path"] == MANIFEST && e["text"].is_string())
        {
            return Err(Error::Invalid);
        }
        Ok(())
    }
    fn read(&mut self, path: &str, size: u64, source: impl Read) -> Result<()> {
        self.progress.check()?;
        self.budget.admit(path, size)?;
        let mut input = source.take(size + 1);
        let name = path.rsplit('/').next().ok_or(Error::Invalid)?;
        let ext = name
            .rsplit_once('.')
            .map_or("", |(_, ext)| ext)
            .to_ascii_lowercase();
        let file = path
            .strip_prefix("files/")
            .and_then(|s| s.split_once('/'))
            .is_some_and(|(n, f)| {
                !n.is_empty() && n.bytes().all(|c| c.is_ascii_digit()) && f == name
            });
        let paged = self.budget.paged;
        let manifest = self.archive && (path == MANIFEST || (paged && index_page(path)));
        let text = !file && matches!(ext.as_str(), "md" | "markdown" | "txt");
        let audio = matches!(
            ext.as_str(),
            "m4a" | "mp3" | "mp4" | "wav" | "flac" | "aac" | "ogg" | "webm" | "opus" | "oga"
        );
        let limit = if paged {
            size
        } else if self.budget.stored {
            if manifest {
                INDEX_BYTES
            } else if text {
                NOTE_BYTES
            } else if file || audio {
                STORED_TOTAL
            } else {
                32 * MIB
            }
        } else if manifest {
            4 * MIB
        } else if text {
            TEXT
        } else if file {
            64 * MIB
        } else if audio {
            120 * MIB
        } else {
            32 * MIB
        };
        if self.budget.stored && size > limit {
            return Err(Error::TooLarge);
        }
        let entry = if size > limit {
            if self.progress.copy(&mut input, io::sink())?.0 != size || manifest {
                return Err(Error::TooLarge);
            }
            json!({"path":path,"issue":"size","note":text})
        } else if text || manifest {
            if text || paged {
                self.budget.document(size, manifest)?;
            }
            let mut bytes = Vec::new();
            input.read_to_end(&mut bytes)?;
            if bytes.len() as u64 != size {
                return Err(Error::Invalid);
            }
            if paged {
                seal_entry(
                    &mut self.seal,
                    path,
                    size,
                    &media::digest_hex(Sha256::new().chain_update(&bytes))?,
                );
            }
            match String::from_utf8(bytes) {
                Ok(body) if !body.contains('\0') && paged && text => {
                    let range = Body::append(&mut self.bodies, &body)?;
                    let nonblank = body
                        .chars()
                        .any(|c| !(c.is_whitespace() && c != '\u{85}' || c == '\u{feff}'));
                    json!({"path":path,"text":"","body":range,"nonblank":nonblank})
                }
                Ok(body) if !body.contains('\0') => json!({"path":path,"text":body}),
                _ if manifest || paged => return Err(Error::Invalid),
                _ => json!({"path":path,"issue":"encoding","note":true}),
            }
        } else {
            let mut header = Vec::new();
            input.by_ref().take(32).read_to_end(&mut header)?;
            let (kind, suffix) = if file {
                ("file", "bin")
            } else {
                media::classification(name, &header)
            };
            let image = matches!(
                ext.as_str(),
                "jpg" | "jpeg" | "gif" | "webp" | "png" | "avif" | "bmp"
            );
            if size == 0
                || (!file
                    && (image && kind != "image"
                        || audio && kind != "audio"
                        || (image || audio) && size < MIN_MEDIA_BYTES))
            {
                if paged
                    || self.progress.copy(&mut input, io::sink())?.0 + header.len() as u64 != size
                {
                    return Err(Error::Invalid);
                }
                json!({"path":path,"issue":"damaged"})
            } else {
                let id = Uuid::new_v4().to_string();
                let filename = format!("{id}.{suffix}");
                let target = self.folder.path().join(&filename);
                let mut out = File::create_new(&target)?;
                let (copied, digest) = self
                    .progress
                    .copy(header.as_slice().chain(input), &mut out)?;
                if copied != size {
                    return Err(Error::Invalid);
                }
                if paged {
                    seal_entry(&mut self.seal, path, size, &digest);
                }
                out.sync_all()?;
                if (matches!(suffix, "m4a" | "webm")
                    && !paged
                    && !media::audio_container_only(&target, suffix, || {
                        self.progress.check().is_ok()
                    })?)
                    || (suffix == "m4a"
                        && !crate::ai::valid_m4a(media::regular_file(&target)?, || {
                            self.progress.check().is_err()
                        }))
                {
                    if paged {
                        return Err(Error::Invalid);
                    }
                    self.entries.push(json!({"path":path,"issue":"damaged"}));
                    return Ok(());
                }
                let asset = Attachment {
                    id: id.clone(),
                    name: media::safe_name(name),
                    filename,
                    kind: kind.into(),
                    size,
                };
                let entry = json!({"path":path,"asset":asset});
                self.assets.insert(id, (asset, digest));
                entry
            }
        };
        self.entries.push(entry);
        Ok(())
    }
}

// Stage filenames are generated UUIDs. A surviving stage after process death is
// the list of possible publications. Never sweep unrelated managed files.
pub(super) fn recover(root: &Path, db: &Connection) -> Result<()> {
    for item in fs::read_dir(root)? {
        let item = item?;
        let name = item.file_name();
        let Some(id) = name.to_str().and_then(|n| n.strip_prefix(PREFIX)) else {
            continue;
        };
        if valid_id(id).is_err() || media::directory(&item.path()).is_err() {
            continue;
        }
        for entry in fs::read_dir(item.path())? {
            let entry = entry?;
            let Ok(file) = entry.file_name().into_string() else {
                continue;
            };
            let Some((id, _)) = file.split_once('.') else {
                continue;
            };
            if media::safe_filename(id, &file).is_err() || !entry.file_type()?.is_file() {
                continue;
            }
            let target = root.join("media").join(&file);
            if target.try_exists()?
                && !exists(
                    db,
                    "SELECT EXISTS(SELECT 1 FROM attachments WHERE filename=?)",
                    [&file],
                )?
                && media::digest(media::regular_file(&target)?)?
                    == media::digest(media::regular_file(&entry.path())?)?
            {
                fs::remove_file(target)?;
            }
            fs::remove_file(entry.path())?;
        }
        // Finder and other shell integrations can leave unrelated entries.
        if fs::read_dir(item.path())?.next().is_none() {
            fs::remove_dir(item.path())?;
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ImportNote {
    workspace: String,
    id: String,
    day: Option<String>,
    title: String,
    folder: Vec<String>,
    area: String,
    created_at: Option<Value>,
    modified_at: Option<Value>,
    revision: Option<i64>,
    markdown: String,
    body: Option<Body>,
    tags: Vec<String>,
    links: Vec<String>,
    wiki_bindings: Vec<WikiBinding>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Import {
    operation: String,
    spaces: HashMap<String, String>,
    notes: Vec<ImportNote>,
    assets: Vec<String>,
    #[serde(default)]
    names: HashMap<String, String>,
}
fn destination(
    tx: &Transaction,
    ws: &str,
    area: &str,
    path: &[String],
    created: &mut HashMap<String, usize>,
) -> Result<Option<String>> {
    let mut parent = None;
    for segment in path {
        let label = name(segment)?;
        let mut query = tx.prepare_cached(
            "SELECT id,name,filter FROM folders WHERE workspace_id=? AND parent_id IS ? AND area=?",
        )?;
        let mut rows = query.query(params![ws, parent, area])?;
        let mut found = None;
        while let Some(row) = rows.next()? {
            if row.get::<_, String>(1)?.to_lowercase() == label.to_lowercase() {
                if row.get::<_, Option<String>>(2)?.is_some() {
                    return Err(Error::Conflict);
                }
                found = Some(row.get::<_, String>(0)?);
                break;
            }
        }
        parent = Some(if let Some(id) = found {
            id
        } else {
            let id = Uuid::new_v4().to_string();
            tree::unique_name(tx, ws, &id, parent.as_deref(), area, label)?;
            tx.execute(
                "INSERT INTO folders(id,workspace_id,parent_id,name,area) VALUES(?,?,?,?,?)",
                params![id, ws, parent, label, area],
            )?;
            created.insert(id.clone(), 0);
            id
        });
        if let Some(count) = parent.as_ref().and_then(|id| created.get_mut(id)) {
            *count += 1;
        }
    }
    Ok(parent)
}

impl Store {
    pub fn import_result(&self, operation: &str) -> Result<Option<i64>> {
        valid_id(operation)?;
        Ok(self
            .db
            .query_row(
                "SELECT folders FROM note_imports WHERE operation=?",
                [operation],
                |r| r.get(0),
            )
            .optional()?)
    }
    #[cfg(test)]
    pub fn commit_transfer(&mut self, stage: Option<&Stage>, payload: Value) -> Result<i64> {
        let mut file = tempfile::tempfile_in(&self.root)?;
        serde_json::to_writer(&mut file, &payload).map_err(invalid)?;
        self.commit_file(stage, file, None)
    }
    pub fn commit_file(
        &mut self,
        stage: Option<&Stage>,
        mut input: File,
        mut bodies: Option<File>,
    ) -> Result<i64> {
        input.rewind()?;
        let digest = media::digest(input.try_clone()?)?;
        input.rewind()?;
        let request: Import =
            serde_json::from_reader(io::BufReader::new(input)).map_err(invalid)?;
        let digest = if let Some(file) = &mut bodies {
            file.rewind()?;
            let body_digest = media::digest(file.try_clone()?)?;
            let mut cursor = 0;
            for n in &request.notes {
                let body = n.body.ok_or(Error::Invalid)?;
                if body.offset != cursor || !n.markdown.is_empty() {
                    return Err(Error::Invalid);
                }
                cursor = cursor.checked_add(body.length).ok_or(Error::Invalid)?;
            }
            if cursor != file.metadata()?.len() {
                return Err(Error::Invalid);
            }
            format!("{digest}:{body_digest}")
        } else {
            if request
                .notes
                .iter()
                .any(|n| n.body.is_some_and(|b| b.length != 0 || b.offset != 0))
            {
                return Err(Error::Invalid);
            }
            digest
        };
        self.commit_import(stage, request, digest, bodies)
    }
    fn commit_import(
        &mut self,
        stage: Option<&Stage>,
        request: Import,
        digest: String,
        mut bodies: Option<File>,
    ) -> Result<i64> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        if let Some((saved, folders)) = tx
            .query_row(
                "SELECT digest,folders FROM note_imports WHERE operation=?",
                [&request.operation],
                |row| Ok((row.get::<_, String>(0)?, row.get(1)?)),
            )
            .optional()?
        {
            return if saved == digest {
                Ok(folders)
            } else {
                Err(Error::Conflict)
            };
        }
        let stage = stage
            .filter(|s| s.operation == request.operation)
            .ok_or(Error::Missing)?;
        if request.notes.is_empty()
            || request.notes.len() > stage.budget.names.len()
            || request.spaces.len() > request.notes.len()
            || request.assets.len() > stage.assets.len()
        {
            return Err(Error::Invalid);
        }
        for (id, label) in request.spaces {
            if exists(
                &tx,
                "SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=?)",
                [&id],
            )? || label.encode_utf16().count() > 200
            {
                return Err(Error::Conflict);
            }
            apply(&tx, &id.clone(), Mutation::Workspace { id, name: label })?;
        }
        let mut created = HashMap::new();
        let mut planned = HashSet::new();
        let tree_budget = stage.progress.limit as usize;
        let load = |n: &ImportNote, file: &mut Option<File>| -> Result<Option<String>> {
            match (n.body, file.as_mut()) {
                (Some(range), Some(file)) => Ok(Some(range.load(file, tree_budget as u64)?)),
                _ => Ok(None),
            }
        };
        for n in &request.notes {
            let full = load(n, &mut bodies)?;
            let markdown = full.as_deref().unwrap_or(&n.markdown);
            if !planned.insert(&n.id) {
                return Err(Error::Conflict);
            }
            valid_id(&n.id)?;
            tree::area(&tx, &n.workspace, None, Some(&n.area))?;
            if n.title.contains('\0')
                || markdown.contains('\0')
                || n.title.encode_utf16().count() > 200
            {
                return Err(Error::Invalid);
            }
            if let Some(day) = &n.day {
                valid_day(&tx, day)?;
                if n.area != "notes" || !n.folder.is_empty() {
                    return Err(Error::Invalid);
                }
            }
            if let Some(rev) = n.revision {
                let day = n.day.as_ref().ok_or(Error::Invalid)?;
                let current:String=tx.query_row("SELECT markdown FROM notes WHERE workspace_id=? AND id=? AND day=? AND revision=? AND title=? AND deleted_at IS NULL",params![n.workspace,n.id,day,rev,n.title],|r|r.get(0)).optional()?.ok_or(Error::Conflict)?;
                let prior: String =
                    tx.query_row("SELECT wiki_bindings FROM notes WHERE id=?", [&n.id], |r| {
                        r.get(0)
                    })?;
                let prior: Vec<WikiBinding> = serde_json::from_str(&prior).map_err(invalid)?;
                if prior.iter().any(|b| {
                    !n.wiki_bindings
                        .iter()
                        .any(|new| new.ordinal == b.ordinal && new.target_id == b.target_id)
                }) {
                    return Err(Error::Conflict);
                }
                let suffix = markdown.strip_prefix(&current).ok_or(Error::Conflict)?;
                let whitespace = |c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}';
                let added = if current.trim_matches(whitespace).is_empty() {
                    suffix
                } else {
                    suffix.strip_prefix("\n\n---\n\n").ok_or(Error::Conflict)?
                };
                if added.trim_matches(whitespace).is_empty() {
                    return Err(Error::Conflict);
                }
            } else {
                if exists(
                    &tx,
                    "SELECT EXISTS(SELECT 1 FROM notes WHERE id=?)",
                    [&n.id],
                )? {
                    return Err(Error::Conflict);
                }
                // V2 stores a logical tree separately from bounded physical
                // ZIP paths. Budget the ancestor lists for a deep chain.
                let depth = n.folder.len();
                if depth > 64
                    && (!stage.budget.paged
                        || depth
                            .saturating_mul(depth)
                            .saturating_mul(std::mem::size_of::<String>())
                            > tree_budget)
                {
                    return Err(Error::TooLarge);
                }
                let folder = destination(&tx, &n.workspace, &n.area, &n.folder, &mut created)?;
                // Insert final text once. Updating a placeholder invokes the FTS
                // trigger's full scan by unindexed ID for every imported row.
                // Keep the same initial revision and empty history entry.
                if let Some(day) = &n.day {
                    if exists(&tx,"SELECT EXISTS(SELECT 1 FROM notes WHERE workspace_id=? AND day=? AND deleted_at IS NULL)",params![n.workspace,day])? {return Err(Error::Conflict);}
                }
                let saved = !n.title.is_empty() || !markdown.is_empty();
                // Optional source dates from the portable manifest are untrusted.
                // Keep canonical UTC instants and treat malformed values as unknown.
                tx.prepare_cached(
                    "INSERT INTO notes(id,workspace_id,day,folder_id,area,title,markdown,revision,created_at,modified_at)
                     VALUES(?1,?2,?3,?4,?5,?6,?7,?8,
                        CASE WHEN ?3 IS NULL AND ?9 NOT LIKE '0000%'
                             AND ?9=strftime('%Y-%m-%dT%H:%M:%fZ',?9,'+0 seconds') THEN ?9 END,
                        CASE WHEN ?3 IS NULL AND ?10 NOT LIKE '0000%'
                             AND ?10=strftime('%Y-%m-%dT%H:%M:%fZ',?10,'+0 seconds') THEN ?10 END)",
                )?.execute(params![
                    n.id,n.workspace,n.day,folder,n.area,n.title,markdown,saved,
                    n.created_at.as_ref().and_then(Value::as_str),
                    n.modified_at.as_ref().and_then(Value::as_str),
                ])?;
                if saved {
                    tx.prepare_cached("INSERT INTO note_versions(note_id,revision,title,markdown,updated_at) SELECT id,0,'','',updated_at FROM notes WHERE id=?")?.execute([&n.id])?;
                }
            }
        }
        // Keep large imports usable on first open. Only newly created
        // branches get a default. Never change an existing expansion choice.
        let folders = created.len() as i64;
        for (id, count) in created {
            if count > 1000 {
                tx.prepare_cached(
                    "INSERT INTO folder_preferences(folder_id,expanded) VALUES(?,0)",
                )?
                .execute([id])?;
            }
        }
        // Every identity now exists, including forward and cyclic targets.
        for mut n in request.notes {
            if n.revision.is_some() || !n.wiki_bindings.is_empty() {
                if let Some(full) = load(&n, &mut bodies)? {
                    n.markdown = full;
                }
            }
            let Some(revision) = n.revision else {
                if !n.wiki_bindings.is_empty() {
                    let bindings = serialize_wiki_bindings(
                        &tx,
                        &n.workspace,
                        &n.id,
                        &n.markdown,
                        n.wiki_bindings,
                    )?;
                    tx.prepare_cached("UPDATE notes SET wiki_bindings=? WHERE id=?")?
                        .execute(params![bindings, n.id])?;
                }
                write_references(&tx, &n.id, n.tags, n.links)?;
                continue;
            };
            apply(
                &tx,
                &n.workspace,
                Mutation::SaveNote {
                    id: n.id,
                    revision,
                    title: n.title,
                    markdown: n.markdown,
                    tags: n.tags,
                    links: n.links,
                    wiki_bindings: Some(n.wiki_bindings),
                    checklist: None,
                    task_epoch: None,
                    wiki_rename: None,
                    expected_wiki_token: None,
                },
            )?;
        }
        tx.execute(
            "INSERT INTO note_imports VALUES(?,?,?)",
            params![request.operation, digest, folders],
        )?;
        let media = self.root.join("media");
        media::directory(&media)?;
        let mut published = Vec::new();
        let result = (|| {
            media::sync_dir(stage.folder.path())?;
            media::sync_dir(&self.root)?;
            for id in request.assets {
                let (asset, checksum) = stage.assets.get(&id).ok_or(Error::Missing)?;
                let source = stage.folder.path().join(&asset.filename);
                let target = media.join(&asset.filename);
                fs::hard_link(source, &target)?;
                published.push(target.clone());
                media::verify_file(&target, asset.size, Some(checksum))?;
                tx.execute(
                    "INSERT INTO attachments VALUES(?,?,?,?,?,?)",
                    params![
                        id,
                        request
                            .names
                            .get(&id)
                            .map(|name| media::safe_name(name))
                            .unwrap_or_else(|| asset.name.clone()),
                        asset.filename,
                        asset.kind,
                        asset.size as i64,
                        checksum
                    ],
                )?;
            }
            media::sync_dir(&media)?;
            #[cfg(test)]
            crate::tests::checkpoint("notes-before");
            tx.commit()?;
            #[cfg(test)]
            crate::tests::checkpoint("notes-after");
            Ok(folders)
        })();
        if result.is_err() {
            for file in published {
                if !exists(
                    &self.db,
                    "SELECT EXISTS(SELECT 1 FROM attachments WHERE filename=?)",
                    [file
                        .file_name()
                        .and_then(|s| s.to_str())
                        .ok_or(Error::Invalid)?],
                )? {
                    let _ = fs::remove_file(file);
                }
            }
        }
        result
    }
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
#[cfg(test)]
pub(crate) struct Package {
    documents: Vec<(String, String)>,
    assets: Vec<(String, String)>,
}
impl Store {
    pub fn transfer_snapshot(
        &self,
        spaces: Vec<String>,
        days: Option<Vec<String>>,
        progress: &Progress,
        out: &mut impl Write,
        bodies: &mut File,
    ) -> Result<usize> {
        let mut projection = 0usize;
        let tx = self.db.unchecked_transaction()?;
        let mut seen = HashSet::new();
        let filter = days
            .as_ref()
            .map(serde_json::to_string)
            .transpose()
            .map_err(invalid)?;
        for ws in spaces {
            valid_id(&ws)?;
            if !seen.insert(ws.clone()) {
                return Err(Error::Invalid);
            }
            let name: String =
                tx.query_row("SELECT name FROM workspaces WHERE id=?", [&ws], |row| {
                    row.get(0)
                })?;
            let folders = if filter.is_some() {
                vec![]
            } else {
                self.folders(&ws)?
            };
            let header = json!({"id":ws,"name":name,"folders":folders}).to_string();
            writeln!(out, "{header}")?;
            let mut query=tx.prepare_cached("SELECT json_object('id',id,'title',title,'markdown','','folderId',folder_id,'day',day,
              'revision',revision,'area',area,'wikiBindings',json(wiki_bindings),'createdAt',created_at,'modifiedAt',modified_at),
              markdown FROM notes WHERE workspace_id=?1 AND deleted_at IS NULL AND (?2 IS NULL OR day IN (SELECT value FROM json_each(?2))) ORDER BY id")?;
            let mut rows = query.query(params![ws, filter])?;
            while let Some(row) = rows.next()? {
                progress.check()?;
                let mut line: Value =
                    serde_json::from_str(&row.get::<_, String>(0)?).map_err(invalid)?;
                let text = row.get::<_, String>(1)?;
                line["body"] = json!(Body::append(bodies, &text)?);
                // A folder chain can recur in every manifest row. Each
                // reference may expand into escaped and relative ZIP paths.
                let refs = text.bytes().filter(|c| *c == b'[').count();
                projection = projection
                    .saturating_add(header.len())
                    .saturating_add(text.len())
                    .saturating_add(refs.saturating_mul(8192));
                writeln!(out, "{line}")?;
            }
        }
        if filter.is_none() {
            let mut query=tx.prepare("SELECT json_object('id',id,'name',name,'filename',filename,'kind',kind,'size',size,'sha256',sha256) FROM attachments")?;
            let mut rows = query.query([])?;
            while let Some(row) = rows.next()? {
                progress.check()?;
                writeln!(out, "{}", row.get::<_, String>(0)?)?;
            }
        }
        tx.commit()?;
        Ok(projection)
    }
    #[cfg(test)]
    pub fn export_package(
        &self,
        downloads: &Path,
        package: Package,
        progress: &Progress,
    ) -> Result<String> {
        self.write_package(
            downloads,
            package.documents.into_iter().map(Ok),
            package
                .assets
                .into_iter()
                .map(|(path, id)| (path, id, None))
                .collect(),
            progress,
        )
    }
    pub fn write_package(
        &self,
        downloads: &Path,
        documents: impl Iterator<Item = Result<(String, String)>>,
        assets: Vec<(String, String, Option<String>)>,
        progress: &Progress,
    ) -> Result<String> {
        let mut budget = Budget {
            stored: true,
            paged: true,
            remaining: progress.limit,
            ..Budget::default()
        };
        let mut seal = Sha256::new();
        let (_marker, mut file) = temporary_export(&self.root, downloads)?;
        let mut zip = ZipWriter::new(file.as_file_mut());
        zip.set_comment(PAGED).map_err(invalid)?;
        let opts = SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        let mut manifest = false;
        for document in documents {
            let (path, text) = document?;
            manifest |= path == MANIFEST;
            progress.check()?;
            let size = text.len() as u64;
            budget.admit(&path, size)?;
            budget.document(size, index_page(&path))?;
            if !index_page(&path) && !path.ends_with(".md") {
                return Err(Error::Invalid);
            }
            zip.start_file(&path, opts.large_file(size >= u32::MAX as u64))
                .map_err(invalid)?;
            let digest = media::digest_hex(Sha256::new().chain_update(text.as_bytes()))?;
            seal_entry(&mut seal, &path, size, &digest);
            zip.write_all(text.as_bytes())?;
        }
        if !manifest {
            return Err(Error::Invalid);
        }
        for (path, id, captured) in assets {
            progress.check()?;
            let (asset, expected) = self.attachment_metadata(&id)?;
            if captured.is_some() && captured != expected {
                return Err(Error::Conflict);
            }
            // A direct editor drop can match a signature alone (e.g. "BM").
            // Do not publish a media entry the strict reader would reject.
            if asset.size == 0 || asset.kind != "file" && asset.size < MIN_MEDIA_BYTES {
                return Err(Error::Invalid);
            }
            if asset.kind == "audio"
                && asset.filename.ends_with(".m4a")
                && !crate::ai::valid_m4a(
                    media::regular_file(&self.root.join("media").join(&asset.filename))?,
                    || progress.check().is_err(),
                )
            {
                return Err(Error::Invalid);
            }
            budget.admit(&path, asset.size)?;
            zip.start_file(&path, opts.large_file(asset.size >= u32::MAX as u64))
                .map_err(invalid)?;
            let input = media::regular_file(&self.root.join("media").join(asset.filename))?;
            let (copied, checksum) = progress.copy(input.take(asset.size + 1), &mut zip)?;
            seal_entry(&mut seal, &path, copied, &checksum);
            if copied != asset.size || expected.is_some_and(|hash| hash != checksum) {
                return Err(Error::File);
            }
        }
        zip.start_file(SEAL, opts).map_err(invalid)?;
        zip.write_all(media::digest_hex(seal)?.as_bytes())?;
        let output = zip.finish().map_err(invalid)?;
        budget.directory(output)?;
        output.sync_all()?;
        progress.check()?;
        publish(file, downloads, "Plumb", "zip")
    }
}

const OUTPUT_PREFIX: &str = ".plumb-export-";

pub(crate) fn temporary_export(
    root: &Path,
    downloads: &Path,
) -> Result<(tempfile::NamedTempFile, tempfile::NamedTempFile)> {
    let name = format!("{OUTPUT_PREFIX}{}", Uuid::new_v4());
    let mut builder = tempfile::Builder::new();
    builder.prefix(&name).rand_bytes(0);
    let marker = builder.tempfile_in(root)?;
    media::sync_dir(root)?;
    let file = builder.suffix(".partial").tempfile_in(downloads)?;
    Ok((marker, file))
}

// A private marker records only the operation ID. Never accept a path from
// the marker or glob for unrelated temporary files in Downloads.
pub(crate) fn recover_exports(root: &Path, downloads: &Path) -> Result<()> {
    for entry in fs::read_dir(root)? {
        let entry = entry?;
        let name = entry.file_name();
        let Some(id) = name.to_str().and_then(|n| n.strip_prefix(OUTPUT_PREFIX)) else {
            continue;
        };
        if valid_id(id).is_err() || !entry.file_type()?.is_file() {
            continue;
        }
        let partial = downloads.join(format!("{OUTPUT_PREFIX}{id}.partial"));
        if partial.try_exists()? {
            fs::remove_file(partial)?;
        }
        fs::remove_file(entry.path())?;
    }
    Ok(())
}

pub(crate) fn publish(
    mut file: tempfile::NamedTempFile,
    downloads: &Path,
    stem: &str,
    ext: &str,
) -> Result<String> {
    file.as_file().sync_all()?;
    for index in 0..10000 {
        let name = if index == 0 {
            format!("{stem}.{ext}")
        } else {
            format!("{stem} ({index}).{ext}")
        };
        match file.persist_noclobber(downloads.join(&name)) {
            Ok(_) => return Ok(name),
            Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => file = e.file,
            Err(_) => return Err(Error::File),
        }
    }
    Err(Error::File)
}
#[cfg(test)]
mod tests {
    use super::*;
    fn limited_volume() -> tempfile::TempDir {
        let volume = PathBuf::from(
            std::env::var_os("PLUMB_TEST_SMALL_VOLUME").expect("dedicated test volume"),
        );
        assert!(volume.is_absolute());
        media::directory(&volume).unwrap();
        assert_eq!(fs::read_dir(&volume).unwrap().count(), 0);
        tempfile::tempdir_in(volume).unwrap()
    }

    // Only the explicit, empty test volume may receive pressure. A wrong
    // path must fail the probe after at most 129 MiB of synthetic writes.
    fn exhaust(target: &Path) -> (File, u64) {
        let mut pressure = tempfile::tempfile_in(target).unwrap();
        let block = vec![42; MIB as usize];
        let error = (0..129)
            .try_for_each(|_| pressure.write_all(&block))
            .unwrap_err();
        eprintln!("Volume probe: {error:?}");
        assert_eq!(error.kind(), io::ErrorKind::StorageFull);
        let size = pressure.metadata().unwrap().len();
        assert!(size >= 4 * MIB);
        (pressure, size)
    }

    #[test]
    #[ignore = "requires a disposable small volume in PLUMB_TEST_SMALL_VOLUME"]
    fn exhausted_volume_export_and_staging() {
        let limited = limited_volume();
        let target = limited.path();
        let spare = tempfile::tempdir().unwrap();
        let (probe, size) = exhaust(target);
        drop(probe);
        let block = vec![42; MIB as usize];
        let store = Store::open(spare.path().join("source")).unwrap();
        let src = spare.path().join("sample.bin");
        let mut out = File::create_new(&src).unwrap();
        for _ in 0..(size / MIB + 2) {
            out.write_all(&block).unwrap();
        }
        drop(out);
        let asset = store
            .import_files(std::slice::from_ref(&src))
            .unwrap()
            .remove(0);
        let package = || Package {
            documents: vec![(MANIFEST.into(), "{}".into())],
            assets: vec![("files/1/sample.bin".into(), asset.id.clone())],
        };
        let old = target.join("Plumb.zip");
        fs::write(&old, b"previous").unwrap();
        assert!(store
            .export_package(target, package(), &Progress::default())
            .is_err());
        assert_eq!(fs::read(&old).unwrap(), b"previous");
        assert_eq!(target.read_dir().unwrap().count(), 1);
        assert!(store.attachment(&asset.id).is_ok());
        let published = store
            .export_package(spare.path(), package(), &Progress::default())
            .unwrap();
        let zip = spare.path().join(published);
        eprintln!("Export preserved old archive, cleared partial and succeeded on retry");
        assert!(Stage::prepare(target, vec![zip.clone()]).is_err());
        assert_eq!(target.read_dir().unwrap().count(), 1);
        let retry = Stage::prepare(spare.path(), vec![zip]).unwrap();
        assert_eq!(retry.assets.len(), 1);
        eprintln!("Stage failed cleanly and succeeded on retry");

        let name = store
            .write_package(
                spare.path(),
                (0..size / MIB + 2)
                    .map(|i| Ok((format!("notes/{i}.md"), "x".repeat(MIB as usize))))
                    .chain([Ok((MANIFEST.into(), "{}".into()))]),
                vec![],
                &Progress::default(),
            )
            .unwrap();
        let zip = spare.path().join(name);
        assert!(matches!(
            Stage::prepare(target, vec![zip.clone()]),
            Err(Error::File)
        ));
        assert_eq!(target.read_dir().unwrap().count(), 1);
        let retry = Stage::prepare(spare.path(), vec![zip]).unwrap();
        assert_eq!(
            retry.bodies.metadata().unwrap().len(),
            (size / MIB + 2) * MIB
        );
        eprintln!("Markdown spool failed cleanly and succeeded on retry");
    }

    #[test]
    #[ignore = "requires a disposable local volume with WAL support in PLUMB_TEST_SMALL_VOLUME"]
    fn exhausted_volume_sqlite_rollback_and_retry() {
        let limited = limited_volume();
        let target = limited.path();
        let spare = tempfile::tempdir().unwrap();
        let root = target.join("destination");
        let mut dest = Store::open(root.clone()).unwrap();
        let ws = dest.bootstrap("en").unwrap()["systemWorkspaceId"]
            .as_str()
            .unwrap()
            .to_string();
        let note = spare.path().join("test.md");
        fs::write(&note, b"sample").unwrap();
        let stage = Stage::prepare(&root, vec![note]).unwrap();
        let id = Uuid::new_v4().to_string();
        let mut bodies = tempfile::tempfile_in(spare.path()).unwrap();
        let range = Body::append(&mut bodies, &"x".repeat(2 * MIB as usize)).unwrap();
        let data = json!({"operation":stage.operation,"spaces":{},"assets":[],"notes":[
            {"id":id,"workspace":ws,"area":"notes","folder":["Folder"],"title":"sample","markdown":"","body":range,"tags":[],"links":[],"wikiBindings":[]}
        ]});
        let mut request = tempfile::tempfile_in(spare.path()).unwrap();
        serde_json::to_writer(&mut request, &data).unwrap();
        let commit = |db: &mut Store, s: Option<&Stage>| {
            db.commit_file(
                s,
                request.try_clone().unwrap(),
                Some(bodies.try_clone().unwrap()),
            )
        };
        let (pressure, size) = exhaust(target);
        // Leave enough for metadata, too little for the imported text + FTS.
        pressure.set_len(size - MIB / 2).unwrap();
        let result = commit(&mut dest, Some(&stage));
        eprintln!("Import under pressure: {result:?}");
        assert!(matches!(result, Err(Error::Database)));
        drop(pressure);
        assert_eq!(dest.import_result(&stage.operation).unwrap(), None);
        assert_eq!(
            dest.snapshot(&ws).unwrap()["notes"]
                .as_array()
                .unwrap()
                .len(),
            0
        );
        assert_eq!(commit(&mut dest, Some(&stage)).unwrap(), 1);
        drop(stage);
        drop(dest);
        let mut reopened = Store::open(root).unwrap();
        assert_eq!(commit(&mut reopened, None).unwrap(), 1);
        assert_eq!(
            reopened.snapshot(&ws).unwrap()["notes"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn large_import_only_collapses_new_large_branches() {
        let tmp = tempfile::tempdir().unwrap();
        let mut store = Store::open(tmp.path().join("store")).unwrap();
        let ws = store.bootstrap("en").unwrap()["systemWorkspaceId"]
            .as_str()
            .unwrap()
            .to_string();
        let existing = Uuid::new_v4().to_string();
        store
            .db
            .execute(
                "INSERT INTO folders(id,workspace_id,name,area) VALUES(?,?,'Existing','notes')",
                params![existing, ws],
            )
            .unwrap();
        store
            .db
            .execute(
                "INSERT INTO folder_preferences(folder_id,expanded) VALUES(?,1)",
                [&existing],
            )
            .unwrap();
        let zip = store
            .write_package(
                tmp.path(),
                (0..1002)
                    .map(|i| Ok((format!("notes/{i}.md"), String::new())))
                    .chain([Ok((MANIFEST.into(), "{}".into()))]),
                vec![],
                &Progress::default(),
            )
            .unwrap();
        let stage = Stage::prepare(&store.root, vec![tmp.path().join(zip)]).unwrap();
        let notes=(0..1002).map(|i|json!({"id":Uuid::new_v4().to_string(),"workspace":ws,"area":"notes","folder":["Existing",if i==0{"Small"}else{"Large"}],"title":i.to_string(),"markdown":"","tags":[],"links":[],"wikiBindings":[]})).collect::<Vec<_>>();
        let data = json!({"operation":stage.operation,"spaces":{},"assets":[],"notes":notes});
        assert_eq!(store.commit_transfer(Some(&stage), data).unwrap(), 2);
        let folders = store.folders(&ws).unwrap();
        for folder in folders {
            assert_eq!(folder["expanded"], folder["name"] != "Large");
        }
    }

    #[test]
    fn workspace_reads_are_scoped_and_reject_stale_bytes() {
        let tmp = tempfile::tempdir().unwrap();
        let mut store = Store::open(tmp.path().join("store")).unwrap();
        let ws = store.bootstrap("en").unwrap()["systemWorkspaceId"]
            .as_str()
            .unwrap()
            .to_string();
        let id = Uuid::new_v4().to_string();
        let text = "a💡";
        store
            .db
            .execute(
                "INSERT INTO notes(id,workspace_id,markdown) VALUES(?,?,?)",
                params![id, ws, text],
            )
            .unwrap();
        let token = store.snapshot_since(&ws, "").unwrap()["snapshotToken"]
            .as_str()
            .unwrap()
            .to_owned();
        assert_eq!(
            store
                .snapshot_text(&ws, &token, vec![(id.clone(), 0, 2), (id.clone(), 2, 3)])
                .unwrap(),
            text.as_bytes()
        );
        assert!(store
            .snapshot_text(&ws, &token, vec![(id.clone(), 0, 1024 * 1024 + 1)])
            .is_err());
        assert!(store
            .snapshot_text(&ws, &token, vec![(id.clone(), 1, 5)])
            .is_err());
        assert!(store
            .snapshot_text(
                &Uuid::new_v4().to_string(),
                &token,
                vec![(id.clone(), 0, 1)]
            )
            .is_err());
        store
            .db
            .execute("UPDATE notes SET markdown='other' WHERE id=?", [&id])
            .unwrap();
        assert!(matches!(
            store.snapshot_text(&ws, &token, vec![(id, 0, 1)]),
            Err(Error::Conflict)
        ));
    }

    #[test]
    fn body_ranges_preserve_bytes_and_bind_receipt_to_text() {
        let tmp = tempfile::tempdir().unwrap();
        let mut db = Store::open(tmp.path().join("store")).unwrap();
        let ws = db.bootstrap("en").unwrap()["systemWorkspaceId"]
            .as_str()
            .unwrap()
            .to_owned();
        let path = tmp.path().join("test.zip");
        archive(&path, &["a.md", "b.md", "c.md"]);
        let stage = Stage::prepare(&db.root, vec![path]).unwrap();
        let mut bodies = tempfile::tempfile_in(tmp.path()).unwrap();
        let mut notes = Vec::new();
        for (i, text) in ["", "\u{feff}Первый\r\n", "📝"].iter().enumerate() {
            let range = Body::append(&mut bodies, text).unwrap();
            notes.push(json!({"id":Uuid::new_v4().to_string(),"workspace":ws,"area":"notes","folder":[],"title":i.to_string(),"markdown":"","body":range,"tags":[],"links":[],"wikiBindings":[]}));
        }
        let data = json!({"operation":stage.operation,"spaces":{},"assets":[],"notes":notes});
        let commit = |db: &mut Store, payload: &Value, bodies: &File| {
            let mut input = tempfile::tempfile_in(tmp.path()).unwrap();
            serde_json::to_writer(&mut input, payload).unwrap();
            db.commit_file(Some(&stage), input, Some(bodies.try_clone().unwrap()))
        };
        let mut invalid = data.clone();
        invalid["notes"][2]["body"]["offset"] = json!(0);
        assert!(matches!(
            commit(&mut db, &invalid, &bodies),
            Err(Error::Invalid)
        ));
        assert_eq!(db.import_result(&stage.operation).unwrap(), None);
        commit(&mut db, &data, &bodies).unwrap();
        commit(&mut db, &data, &bodies).unwrap();
        bodies.rewind().unwrap();
        bodies.write_all(b"abc").unwrap();
        assert!(matches!(
            commit(&mut db, &data, &bodies),
            Err(Error::Conflict)
        ));
        let snapshot = db.snapshot(&ws).unwrap();
        let rows = snapshot["notes"].as_array().unwrap();
        assert_eq!(rows.len(), 3);
        for (i, text) in ["", "\u{feff}Первый\r\n", "📝"].iter().enumerate() {
            let title = i.to_string();
            assert_eq!(
                rows.iter().find(|r| r["title"] == title).unwrap()["markdown"],
                *text
            );
        }
    }

    #[test]
    fn limits_and_paths() {
        for value in [
            "../escape",
            "a/../x",
            "/root",
            "c:/file",
            "a//b",
            "bad\\path",
            "NUL.txt",
            "a/aux",
            "COM¹.md",
            "bad.",
        ] {
            assert!(Budget::default().admit(value, 1).is_err(), "{value}");
        }
        let mut budget = Budget::default();
        budget.admit("é.md", TOTAL).unwrap();
        assert!(budget.admit("E\u{301}.md", 0).is_err());
        assert!(budget.admit("more.md", 1).is_err());
        assert!(budget.note(TEXT + 1).is_err());
        assert!(budget.admit(&"a/".repeat(66), 0).is_err());
    }

    fn archive(path: &Path, names: &[&str]) {
        let mut zip = ZipWriter::new(File::create_new(path).unwrap());
        for name in names {
            zip.start_file(
                *name,
                SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored),
            )
            .unwrap();
            zip.write_all(b"hello world").unwrap();
        }
        zip.finish().unwrap();
    }
    #[test]
    fn stored_profile_checks_method_manifest_and_zip64_footer() {
        for (name, method, ok) in [
            (MANIFEST, zip::CompressionMethod::Stored, true),
            ("PLUMB.JSON", zip::CompressionMethod::Stored, false),
            (MANIFEST, zip::CompressionMethod::Deflated, false),
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let path = tmp.path().join("archive.zip");
            let mut writer = ZipWriter::new(File::create_new(&path).unwrap());
            writer.set_comment(PROFILE).unwrap();
            writer.set_raw_zip64_extensible_data_sector(Box::default());
            writer
                .start_file(
                    name,
                    SimpleFileOptions::default().compression_method(method),
                )
                .unwrap();
            writer.write_all(b"{}").unwrap();
            writer.finish().unwrap();
            assert_eq!(Stage::prepare(tmp.path(), vec![path.clone()]).is_ok(), ok);
            if ok {
                let mut bytes = fs::read(&path).unwrap();
                let offset = bytes.windows(4).rposition(|w| w == b"PK\x06\x06").unwrap();
                bytes[offset + 40..offset + 48].copy_from_slice(&u64::MAX.to_le_bytes());
                fs::write(&path, bytes).unwrap();
                assert!(Stage::prepare(tmp.path(), vec![path]).is_err());
            }
        }
    }

    #[test]
    fn stored_limits_cancellation_integrity_and_retry() {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("library");
        let store = Store::open(root.clone()).unwrap();
        let asset = store.import_bytes("file.bin", b"1234").unwrap();
        let media = root.join("media").join(&asset.filename);
        let package = || Package {
            documents: vec![
                (MANIFEST.into(), "{}".into()),
                ("notes/A.md".into(), "X".repeat(600000)),
            ],
            assets: vec![("files/1/file.bin".into(), asset.id.clone())],
        };
        let cancelled = Progress::default();
        cancelled.cancel();
        assert!(store
            .export_package(tmp.path(), package(), &cancelled)
            .is_err());
        fs::write(&media, b"9999").unwrap();
        assert!(store
            .export_package(tmp.path(), package(), &Progress::default())
            .is_err());
        assert_eq!(tmp.path().read_dir().unwrap().count(), 1);
        fs::write(&media, b"1234").unwrap();
        let name = store
            .export_package(tmp.path(), package(), &Progress::default())
            .unwrap();
        let path = tmp.path().join(name);
        assert!(Stage::prepare_with(&root, vec![path.clone()], cancelled).is_err());
        assert!(!root
            .read_dir()
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().starts_with(PREFIX)));
        let mut stage = Stage::prepare(&root, vec![path]).unwrap();
        let body: Body = serde_json::from_value(stage.entries[1]["body"].clone()).unwrap();
        assert_eq!(
            body.load(&mut stage.bodies, MIB).unwrap(),
            "X".repeat(600000)
        );
        assert_eq!(stage.entries[1]["text"], "");
        let mut budget = Budget {
            stored: true,
            ..Budget::default()
        };
        budget.admit("large.bin", STORED_TOTAL).unwrap();
        assert!(budget.admit("extra", 1).is_err());
        assert!(budget.note(NOTE_BYTES + 1).is_err());
    }

    #[test]
    fn note_dates_import_preserves_known_instants_and_ignores_invalid_metadata() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("library");
        let mut store = Store::open(root.clone()).unwrap();
        let workspace = store.bootstrap("en").unwrap()["systemWorkspaceId"]
            .as_str()
            .unwrap()
            .to_owned();
        let files = ["known.md", "unknown.md", "journal.md", "legacy.md"].map(|name| {
            let path = dir.path().join(name);
            fs::write(&path, "source\r\n").unwrap();
            path
        });
        let stage = Stage::prepare(&root, files.into()).unwrap();
        let ids: [String; 4] = std::array::from_fn(|_| Uuid::new_v4().to_string());
        let [known, invalid, journal, legacy] = &ids;
        let first = "2024-02-29T23:59:59.001Z";
        let last = "2026-03-03T08:01:02.003Z";
        let mut payload = json!({"operation":stage.operation,"spaces":{},"assets":[],"notes":ids.iter().map(|id| {
            json!({"id":id,"workspace":workspace,"area":"notes","folder":[],"title":"Source",
                   "markdown":"source\r\n","wikiBindings":[],"links":[],"tags":[]})
        }).collect::<Vec<_>>()});
        for i in [0, 2] {
            payload["notes"][i]["createdAt"] = json!(first);
            payload["notes"][i]["modifiedAt"] = json!(last);
        }
        payload["notes"][1]["createdAt"] = json!("2025-02-29T23:59:59.001Z");
        payload["notes"][1]["modifiedAt"] = json!({"invalid": true});
        payload["notes"][2]["day"] = json!("2024-02-29");
        assert_eq!(
            store
                .commit_transfer(Some(&stage), payload.clone())
                .unwrap(),
            0
        );
        assert_eq!(store.commit_transfer(None, payload).unwrap(), 0);
        let read = |s: &Store, id: &str| -> (Option<String>, Option<String>, String) {
            s.db.query_row(
                "SELECT created_at,modified_at,markdown FROM notes WHERE id=?",
                [id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .unwrap()
        };
        assert_eq!(
            read(&store, known),
            (Some(first.into()), Some(last.into()), "source\r\n".into())
        );
        for id in [invalid, journal, legacy] {
            assert_eq!(read(&store, id), (None, None, "source\r\n".into()));
        }
        let mut out = Vec::new();
        let mut bodies = tempfile::tempfile_in(&store.root).unwrap();
        store
            .transfer_snapshot(
                vec![workspace.clone()],
                None,
                &Progress::default(),
                &mut out,
                &mut bodies,
            )
            .unwrap();
        let rows = String::from_utf8(out).unwrap();
        let catalog: Vec<Value> = rows
            .lines()
            .skip(1)
            .map(|row| serde_json::from_str(row).unwrap())
            .collect();
        assert_eq!(catalog.len(), 4);
        let export = catalog.iter().find(|row| row["id"] == *known).unwrap();
        assert_eq!(export["createdAt"], first);
        assert_eq!(export["modifiedAt"], last);

        let save = |markdown: &str| {
            serde_json::from_value(json!({"kind":"saveNote","id":legacy,
            "revision":1,"title":"Source","markdown":markdown,"wikiBindings":[],"links":[],"tags":[]})).unwrap()
        };
        store.mutate(&workspace, save("source\r\n")).unwrap();
        assert_eq!(read(&store, legacy), (None, None, "source\r\n".into()));
        store.mutate(&workspace, save("Edited")).unwrap();
        let (created, modified, text) = read(&store, legacy);
        assert!(created.is_none());
        assert!(modified.is_some());
        assert_eq!(text, "Edited");
    }

    #[test]
    fn export_freezes_text_and_rejects_replaced_catalogue_data() {
        let tmp = tempfile::tempdir().unwrap();
        let mut store = Store::open(tmp.path().join("library")).unwrap();
        let ws = store.bootstrap("en").unwrap()["systemWorkspaceId"]
            .as_str()
            .unwrap()
            .to_owned();
        let id = Uuid::new_v4().to_string();
        store
            .db
            .execute(
                "INSERT INTO notes(id,workspace_id,markdown) VALUES(?,?,'before')",
                params![id, ws],
            )
            .unwrap();
        let asset = store.import_bytes("file.bin", b"before").unwrap();
        let mut out = Vec::new();
        let mut bodies = tempfile::tempfile_in(&store.root).unwrap();
        store
            .transfer_snapshot(vec![ws], None, &Progress::default(), &mut out, &mut bodies)
            .unwrap();
        let hash = store.attachment_metadata(&asset.id).unwrap().1;
        store
            .db
            .execute("UPDATE notes SET markdown='after' WHERE id=?", [id])
            .unwrap();
        let rows = String::from_utf8(out).unwrap();
        let entry = serde_json::from_str::<Value>(rows.lines().nth(1).unwrap()).unwrap();
        let range: Body = serde_json::from_value(entry["body"].clone()).unwrap();
        assert_eq!(entry["markdown"], "");
        assert_eq!(range.load(&mut bodies, MIB).unwrap(), "before");
        store
            .db
            .execute("UPDATE attachments SET sha256=NULL WHERE id=?", [&asset.id])
            .unwrap();
        let result = store.write_package(
            tmp.path(),
            [Ok((MANIFEST.into(), "{}".into()))].into_iter(),
            vec![("files/1/file.bin".into(), asset.id, hash)],
            &Progress::default(),
        );
        assert!(matches!(result, Err(Error::Conflict)));
        assert_eq!(tmp.path().read_dir().unwrap().count(), 1);
    }

    #[test]
    fn rejects_signature_only_media_before_publication_but_allows_short_files() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::open(tmp.path().join("store")).unwrap();
        for (path, bytes) in [
            ("images/a.bmp", b"BM".as_slice()),
            ("audio/a.mp3", b"ID3"),
            ("files/1/a.txt", b"hi"),
        ] {
            let item = store
                .import_bytes(path.rsplit('/').next().unwrap(), bytes)
                .unwrap();
            let result = store.write_package(
                tmp.path(),
                [Ok((
                    MANIFEST.into(),
                    r#"{"version":2,"spaces":{},"notes":{}}"#.into(),
                ))]
                .into_iter(),
                vec![(path.into(), item.id, None)],
                &Progress::default(),
            );
            if path.starts_with("files/") {
                let stage =
                    Stage::prepare(&store.root, vec![tmp.path().join(result.unwrap())]).unwrap();
                assert_eq!(stage.assets.len(), 1);
            } else {
                assert!(matches!(result, Err(Error::Invalid)));
                assert_eq!(tmp.path().read_dir().unwrap().count(), 1);
            }
        }
    }

    #[test]
    fn v2_is_non_expanding_and_detects_a_missing_seal_or_profile() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::open(tmp.path().join("library")).unwrap();
        let name = store
            .write_package(
                tmp.path(),
                [
                    Ok((MANIFEST.into(), "{}".into())),
                    Ok(("notes/x.md".into(), "data".into())),
                ]
                .into_iter(),
                vec![],
                &Progress::default(),
            )
            .unwrap();
        let path = tmp.path().join(name);
        let mut bytes = fs::read(&path).unwrap();
        *bytes.last_mut().unwrap() = b'1';
        fs::write(&path, bytes).unwrap();
        assert!(Stage::prepare(&store.root, vec![path]).is_err());
        for (i, (method, seal)) in [
            (zip::CompressionMethod::Stored, None),
            (zip::CompressionMethod::Stored, Some("0".repeat(64))),
            (zip::CompressionMethod::Deflated, Some("0".repeat(64))),
        ]
        .into_iter()
        .enumerate()
        {
            let path = tmp.path().join(format!("damaged-{i}.zip"));
            let mut writer = ZipWriter::new(File::create_new(&path).unwrap());
            writer.set_comment(PAGED).unwrap();
            let opts = SimpleFileOptions::default().compression_method(method);
            writer.start_file(MANIFEST, opts).unwrap();
            writer.write_all(b"{}").unwrap();
            if let Some(value) = seal {
                writer.start_file(SEAL, opts).unwrap();
                writer.write_all(value.as_bytes()).unwrap();
            }
            writer.finish().unwrap();
            assert!(Stage::prepare(&store.root, vec![path]).is_err());
        }
    }

    #[test]
    fn v2_exact_budget_is_symmetric_in_both_page_orders() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::open(tmp.path().join("store")).unwrap();
        let mut docs = [
            ("notes/A.md".to_string(), "[B](B.md)".repeat(200)),
            ("notes/B.md".into(), "other".into()),
            (MANIFEST.into(), r#"{"version":2,"spaces":{"":"Home"},"notes":{"notes/A.md":{"title":"A","day":null,"area":"notes","folder":[],"wiki":[]}}}"#.into()),
            ("plumb/1.json".into(), r#"{"version":2,"spaces":{},"notes":{"notes/B.md":{"title":"B","day":null,"area":"notes","folder":[],"wiki":[]}}}"#.into()),
        ];
        let progress = |limit| Progress {
            state: Default::default(),
            limit,
        };
        for _ in 0..2 {
            let export = |limit| {
                store.write_package(
                    tmp.path(),
                    docs.iter().cloned().map(Ok),
                    vec![],
                    &progress(limit),
                )
            };
            let original = tmp.path().join(export(TEXT_BYTES).unwrap());
            let bytes = fs::read(&original).unwrap();
            let end = bytes.len() - 22 - PAGED.len();
            assert_eq!(&bytes[end..end + 4], b"PK\x05\x06");
            let directory = u32::from_le_bytes(bytes[end + 12..end + 16].try_into().unwrap());
            let required = u64::from(directory)
                + 5 * 1024
                + docs
                    .iter()
                    .filter(|(p, _)| index_page(p))
                    .map(|(_, t)| t.len() as u64)
                    .sum::<u64>()
                + 1800;
            let read = |file, limit| Stage::prepare_with(&store.root, vec![file], progress(limit));
            assert!(matches!(read(original, required - 1), Err(Error::TooLarge)));
            let before = tmp.path().read_dir().unwrap().count();
            assert!(matches!(export(required - 1), Err(Error::TooLarge)));
            assert_eq!(tmp.path().read_dir().unwrap().count(), before);
            for limit in [required, required + 1] {
                let mut stage = read(tmp.path().join(export(limit).unwrap()), limit).unwrap();
                assert_eq!(stage.entries.len(), docs.len());
                for ((path, text), entry) in docs.iter().zip(&stage.entries) {
                    assert_eq!(&entry["path"], path);
                    if index_page(path) {
                        assert_eq!(&entry["text"], text);
                    } else {
                        let range: Body = serde_json::from_value(entry["body"].clone()).unwrap();
                        assert_eq!(&range.load(&mut stage.bodies, limit).unwrap(), text);
                    }
                }
            }
            docs.rotate_left(2);
        }
    }

    #[test]
    fn v2_charges_text_and_metadata_separately_from_streamed_payloads() {
        let mut budget = Budget {
            stored: true,
            paged: true,
            remaining: TEXT_BYTES + NOTE_BYTES + 1,
            ..Budget::default()
        };
        budget.admit("files/1/first", STORED_TOTAL).unwrap();
        budget.admit("files/2/second", 1).unwrap();
        budget.note(TEXT_BYTES).unwrap();
        budget.note(NOTE_BYTES + 1).unwrap();
        assert!(budget.note(1).is_err());
        assert!(budget.admit("../escape", 1).is_err());
        assert!(budget.admit("files/2/SECOND", 1).is_err());
    }

    #[test]
    #[ignore = "physical ZIP64 directory stress, run separately with --ignored"]
    fn v2_large_central_directory_round_trip() {
        let tmp = tempfile::tempdir().unwrap();
        let store = Store::open(tmp.path().join("library")).unwrap();
        let root = "x".repeat(200) + "/";
        let prefix = root.repeat(4);
        let documents = (0..65536)
            .map(|i| Ok((format!("notes/{prefix}{i}.md"), String::new())))
            .chain([Ok((MANIFEST.into(), "{}".into()))]);
        let name = store
            .write_package(tmp.path(), documents, vec![], &Progress::default())
            .unwrap();
        let stage = Stage::prepare(&store.root, vec![tmp.path().join(name)]).unwrap();
        assert_eq!(stage.entries.len(), 65537);
    }

    #[test]
    fn rejects_corruption_and_unsafe_entries() {
        for names in [
            vec!["../escape.md"],
            vec!["dir/A.md", "dir/a.md"],
            vec!["bad.md"],
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let path = tmp.path().join("notes.zip");
            archive(&path, &names);
            if names == ["bad.md"] {
                let mut bytes = fs::read(&path).unwrap();
                let start = bytes.windows(11).position(|w| w == b"hello world").unwrap();
                bytes[start] ^= 1;
                fs::write(&path, bytes).unwrap();
            }
            assert!(Stage::prepare(tmp.path(), vec![path]).is_err());
            assert_eq!(tmp.path().read_dir().unwrap().count(), 1)
        }
    }

    #[test]
    #[ignore = "requires synthetic cases.json corpus and bundled decoders"]
    fn corpus_extracted_audio_survives_transfer_and_restore() {
        let dir = tempfile::tempdir().unwrap();
        let corpus = PathBuf::from(std::env::var_os("PLUMB_TEST_MEDIA_CORPUS").unwrap());
        let source_root = dir.path().join("source");
        let mut source = Store::open(source_root.clone()).unwrap();
        source.bootstrap("en").unwrap();
        let prepared =
            Store::prepare_audio(&corpus.join("enhanced.mp4"), &source_root, || true).unwrap();
        let master = source.publish_audio(prepared, || true).unwrap();
        assert_eq!(master.kind, "audio");
        assert_eq!(master.name, "enhanced.m4a");
        let expected = fs::read(source_root.join("media").join(&master.filename)).unwrap();
        assert!(!expected.is_empty());
        let package = Package {
            documents: vec![
                (
                    "notes/meeting.md".into(),
                    "[Recording](../audio/enhanced.m4a)".into(),
                ),
                (MANIFEST.into(), "{}".into()),
            ],
            assets: vec![("audio/enhanced.m4a".into(), master.id.clone())],
        };
        let name = source
            .export_package(dir.path(), package, &Progress::default())
            .unwrap();
        drop(source);

        let root = dir.path().join("import");
        let mut store = Store::open(root.clone()).unwrap();
        let workspace = store.bootstrap("en").unwrap()["systemWorkspaceId"]
            .as_str()
            .unwrap()
            .to_owned();
        let stage = Stage::prepare(&root, vec![dir.path().join(name)]).unwrap();
        assert_eq!(stage.assets.len(), 1);
        let (asset, _) = stage.assets.values().next().unwrap();
        assert_eq!(asset.kind, "audio");
        assert_ne!(master.id, asset.id);
        let id = asset.id.clone();
        let markdown = format!(
            "[Recording](/api/audio/{id} \"kakdela-audio:{}\")",
            Uuid::new_v4()
        );
        let req = json!({"operation":stage.operation,"spaces":{},"assets":[id],"notes":[{
            "id":Uuid::new_v4().to_string(),"workspace":workspace,"area":"notes","folder":[],
            "title":"Meeting","markdown":markdown,"wikiBindings":[],"links":[],"tags":[]
        }]});
        store.commit_transfer(Some(&stage), req).unwrap();
        drop(stage);
        drop(store);
        let check = |library: &Store| {
            let item = library.attachment(&id).unwrap();
            assert_eq!(item.kind, "audio");
            assert!(item.filename.ends_with(".m4a"));
            assert_eq!(
                fs::read(library.root.join("media").join(item.filename)).unwrap(),
                expected
            );
            assert_eq!(
                library.snapshot(&workspace).unwrap()["notes"][0]["markdown"],
                markdown
            );
        };
        let imported = Store::open(root).unwrap();
        check(&imported);
        let backup = imported.backup(dir.path()).unwrap();
        drop(imported);
        let restored_root = dir.path().join("restored");
        let mut restored = Store::open(restored_root.clone()).unwrap();
        restored.restore(&backup).unwrap();
        drop(restored);
        check(&Store::open(restored_root).unwrap());
    }

    #[test]
    fn atomic_receipt_media_append_and_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("library");
        let mut store = Store::open(root.clone()).unwrap();
        let workspace = store.bootstrap("en").unwrap()["systemWorkspaceId"]
            .as_str()
            .unwrap()
            .to_string();
        let id = || Uuid::new_v4().to_string();
        let day = id();
        let date = "2026-03-01";
        let task = id();
        store.db.execute("INSERT INTO notes(id,workspace_id,day,markdown,revision,checklist,task_epoch) VALUES(?,?,?,'- [ ] existing',8,?,4)",params![day,workspace,date,json!([{"id":task,"plannedDate":date}]).to_string()]).unwrap();
        let path = dir.path().join("notes.zip");
        archive(&path, &["notes/x.md", "files/1/a.txt", "files/2/a.txt"]);
        let stage = Stage::prepare(&root, vec![path]).unwrap();
        assert_eq!(stage.assets.len(), 2);
        let file = stage.assets.keys().next().unwrap();
        let link = format!("[a.txt](/api/note-files/{file} \"kakdela-file-v1\")");
        let regular = id();
        let mut req = json!({"operation":stage.operation,"spaces":{},"assets":[file],"notes":[
            {"id":regular,"workspace":workspace,"area":"archive","folder":["A","В"],"title":"2026-01-02","markdown":link,"wikiBindings":[],"links":[],"tags":[]},
            {"id":day,"workspace":workspace,"area":"notes","folder":[],"revision":7,"day":date,"title":"","markdown":"- [ ] existing\n\n---\n\nnew","wikiBindings":[],"links":[],"tags":[]}
        ]});
        assert!(matches!(
            store.commit_transfer(Some(&stage), req.clone()),
            Err(Error::Conflict)
        ));
        req["notes"][1]["revision"] = json!(8);
        let pages: i64 = store
            .db
            .pragma_query_value(None, "page_count", |row| row.get(0))
            .unwrap();
        store
            .db
            .pragma_update(None, "max_page_count", pages)
            .unwrap();
        let mut large = req.clone();
        large["notes"][0]["markdown"] = json!("long ".repeat(80000));
        assert!(store.commit_transfer(Some(&stage), large).is_err());
        assert_eq!(store.import_result(&stage.operation).unwrap(), None);
        store
            .db
            .pragma_update(None, "max_page_count", pages + 10000)
            .unwrap();
        let mut fail = req.clone();
        fail["assets"] = json!([file, id()]);
        assert!(store.commit_transfer(Some(&stage), fail).is_err());
        assert!(store.import_result(&stage.operation).unwrap().is_none());
        assert_eq!(root.join("media").read_dir().unwrap().count(), 0);
        assert_eq!(
            store.snapshot(&workspace).unwrap()["notes"]
                .as_array()
                .unwrap()
                .len(),
            1
        );
        assert_eq!(store.commit_transfer(Some(&stage), req.clone()).unwrap(), 2);
        let operation = stage.operation.clone();
        let file = file.clone();
        drop(stage);
        drop(store);
        let mut store = Store::open(root.clone()).unwrap();
        assert_eq!(store.import_result(&operation).unwrap(), Some(2));
        assert_eq!(store.commit_transfer(None, req.clone()).unwrap(), 2);
        req["notes"][0]["title"] = json!("different");
        assert!(matches!(
            store.commit_transfer(None, req),
            Err(Error::Conflict)
        ));
        let snapshot = store.snapshot(&workspace).unwrap();
        let notes = snapshot["notes"].as_array().unwrap();
        assert_eq!(notes.len(), 2);
        let imported = notes.iter().find(|n| n["id"] == regular).unwrap();
        assert_eq!(imported["revision"], 1);
        assert_eq!(
            store.history_snapshot(&workspace, &regular, 0).unwrap()["markdown"],
            ""
        );
        let indexed: String = store
            .db
            .query_row(
                "SELECT markdown FROM note_search WHERE id=?",
                [&regular],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(indexed, link);
        let saved = notes.iter().find(|n| n["id"] == day).unwrap();
        assert_eq!(saved["revision"], 9);
        assert_eq!(saved["checklist"][0]["id"], task);
        assert_eq!(saved["taskEpoch"], 4);
        assert_eq!(saved["markdown"], "- [ ] existing\n\n---\n\nnew");
        assert_eq!(
            store.history_snapshot(&workspace, &day, 8).unwrap()["markdown"],
            "- [ ] existing"
        );
        assert_eq!(
            fs::read(
                root.join("media")
                    .join(store.attachment(&file).unwrap().filename)
            )
            .unwrap(),
            b"hello world"
        );

        let package = || Package {
            documents: vec![
                ("notes/x.md".into(), "[a.txt](../files/1/a.txt)".into()),
                ("plumb.json".into(), "{}".into()),
            ],
            assets: vec![("files/1/a.txt".into(), file.clone())],
        };
        let name = store
            .export_package(dir.path(), package(), &Progress::default())
            .unwrap();
        assert_ne!(
            name,
            store
                .export_package(dir.path(), package(), &Progress::default())
                .unwrap()
        );
        let next = Stage::prepare(&root, vec![dir.path().join(name)]).unwrap();
        let (asset, checksum) = next.assets.values().next().unwrap();
        assert_eq!(asset.name, "a.txt");
        assert_eq!(
            checksum,
            &media::digest(
                media::regular_file(
                    &root
                        .join("media")
                        .join(store.attachment(&file).unwrap().filename)
                )
                .unwrap()
            )
            .unwrap()
        );
        // Simulate process death after publication but before SQL commit.
        let orphan = root.join("media").join(&asset.filename);
        fs::hard_link(next.folder.path().join(&asset.filename), &orphan).unwrap();
        let _ = next.folder.keep();
        drop(store);
        let store = Store::open(root).unwrap();
        assert!(!orphan.exists());
        assert!(store.attachment(&file).is_ok());
    }
    #[test]
    fn reference_archive() {
        let temp = tempfile::tempdir().unwrap();
        let stage = Stage::prepare(
            temp.path(),
            vec![PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../tests/fixtures/kakdela.zip")],
        )
        .unwrap();
        assert_eq!(stage.entries.len(), 10);
        assert_eq!(stage.assets.len(), 2);
        assert_eq!(
            stage
                .entries
                .iter()
                .filter(|e| e["text"]
                    .as_str()
                    .is_some_and(|s| s.contains("../../../../images/")))
                .count(),
            6
        );
    }
}
