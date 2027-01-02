use crate::{
    model::{Attachment, Error, Result, WikiBinding},
    store::{serialize_wiki_bindings, valid_id, Store, MIGRATIONS},
};
use rusqlite::{params, Connection, OpenFlags, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use uuid::Uuid;

const TABLES: &[&str] = &[
    "settings",
    "workspaces",
    "workspace_preferences",
    "note_imports",
    "folders",
    "notes",
    "pending_audio_entries",
    "note_versions",
    "references_index",
    "boards",
    "tasks",
    "calendars",
    "events",
    "attachments",
    "folder_preferences",
    "kanban_columns",
    "card_positions",
    "meeting_series",
    "meeting_slots",
    "ics_subscriptions",
    "dav_accounts",
    "dav_candidates",
    "dav_calendars",
    "ics_files",
    "ics_items",
    "ics_instances",
    "dav_resources",
    "calendar_imports",
    "meeting_notes",
    "calendar_links",
    "moved_wiki_links",
    "audio_jobs",
    "audio_stages",
    "chat_settings",
    "chat_conversations",
    "chat_turns",
    "chat_runs",
    "chat_web_blocked",
    "chat_web_dismissal",
    "chat_receipts",
    "chat_saves",
    "chat_scope",
    "chat_context",
    "chat_policy",
    "chat_authority",
    "chat_actions",
    "chat_files",
    "chat_originals",
    "chat_extracts",
    "chat_snapshots",
    "chat_proofs",
    "chat_followups",
    "chat_followup_files",
    "chat_stages",
    "chat_speech_jobs",
    "chat_speech_parts",
    "memory_state",
    "memory_suppression",
    "memory_facts",
    "memory_changes",
    "memory_origins",
    "memory_operations",
    "memory_runs",
];

fn backup_has_table(version: i64, table: &str) -> bool {
    match table {
        "chat_speech_jobs" | "chat_speech_parts" => version >= 29,
        "note_imports" => version >= 27,
        "dav_candidates" => version >= 24,
        "dav_accounts" | "dav_calendars" | "dav_resources" => version >= 23,
        "ics_subscriptions" => version >= 22,
        "ics_files" | "ics_items" | "ics_instances" | "calendar_imports" => version >= 21,
        "pending_audio_entries" => version >= 20,
        "workspace_preferences" => version >= 19,
        "chat_web_blocked" | "chat_web_dismissal" | "chat_followup_files" => version >= 18,
        "memory_state" | "memory_facts" | "memory_changes" | "memory_origins"
        | "memory_operations" | "memory_runs" | "memory_suppression" => version >= 17,
        "chat_files" | "chat_originals" | "chat_extracts" | "chat_snapshots" | "chat_proofs"
        | "chat_followups" | "chat_stages" => version >= 16,
        "chat_policy" | "chat_authority" | "chat_actions" => version >= 15,
        "chat_scope" | "chat_context" => version >= 14,
        "chat_settings" | "chat_conversations" | "chat_turns" | "chat_runs" | "chat_receipts"
        | "chat_saves" => version >= 13,
        "audio_jobs" | "audio_stages" => version >= 12,
        "calendar_links" | "moved_wiki_links" => version >= 10,
        "folder_preferences" | "kanban_columns" | "card_positions" => version >= 5,
        "meeting_series" | "meeting_slots" | "meeting_notes" => version >= 8,
        _ => true,
    }
}

pub(crate) fn checked_metadata(path: &Path) -> Result<fs::Metadata> {
    let metadata = path.symlink_metadata()?;
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Reject reparse points, including directory junctions.
        if metadata.file_attributes() & 0x400 != 0 {
            return Err(Error::Invalid);
        }
    }
    if metadata.is_symlink() {
        return Err(Error::Invalid);
    }
    Ok(metadata)
}

pub(crate) fn directory(path: &Path) -> Result<()> {
    if !checked_metadata(path)?.is_dir() {
        return Err(Error::Invalid);
    }
    Ok(())
}

pub(crate) fn regular_file(path: &Path) -> Result<File> {
    if !checked_metadata(path)?.is_file() {
        return Err(Error::Invalid);
    }
    Ok(File::open(path)?)
}

pub(crate) fn digest(mut input: File) -> Result<String> {
    let mut hash = Sha256::new();
    let mut buffer = [0; 65536];
    loop {
        let n = input.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        hash.update(&buffer[..n]);
    }
    digest_hex(hash)
}

pub(crate) fn digest_hex(hash: Sha256) -> Result<String> {
    use std::fmt::Write as _;
    let mut result = String::with_capacity(64);
    for byte in hash.finalize() {
        write!(result, "{byte:02x}").unwrap();
    }
    Ok(result)
}

pub(crate) fn verify_file(path: &Path, size: u64, expected: Option<&str>) -> Result<String> {
    let file = regular_file(path)?;
    if file.metadata()?.len() != size {
        return Err(Error::Backup);
    }
    let actual = digest(file)?;
    if expected.is_some_and(|value| value != actual) {
        return Err(Error::Backup);
    }
    Ok(actual)
}

pub(crate) fn classification(name: &str, header: &[u8]) -> (&'static str, &'static str) {
    let riff = |tag: &[u8]| header.starts_with(b"RIFF") && header.get(8..12) == Some(tag);
    if header.starts_with(b"\x89PNG\r\n\x1a\n") {
        return ("image", "png");
    }
    if header.starts_with(&[0xff, 0xd8, 0xff]) {
        return ("image", "jpg");
    }
    if header.starts_with(b"GIF87a") || header.starts_with(b"GIF89a") {
        return ("image", "gif");
    }
    if riff(b"WEBP") {
        return ("image", "webp");
    }
    if header.starts_with(b"BM") {
        return ("image", "bmp");
    }
    if header.get(4..12) == Some(b"ftypavif") {
        return ("image", "avif");
    }
    if riff(b"WAVE") {
        return ("audio", "wav");
    }
    if header.starts_with(b"fLaC") {
        return ("audio", "flac");
    }
    let extension = Path::new(name)
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_ascii_lowercase();
    match extension.as_str() {
        "mp3" if header.starts_with(b"ID3") || header.first() == Some(&0xff) => ("audio", "mp3"),
        "aac" if header.first() == Some(&0xff) => ("audio", "aac"),
        "m4a" | "mp4" if header.get(4..8) == Some(b"ftyp") => ("audio", "m4a"),
        "ogg" | "oga" | "opus" if header.starts_with(b"OggS") => ("audio", "ogg"),
        "webm" if header.starts_with(&[0x1a, 0x45, 0xdf, 0xa3]) => ("audio", "webm"),
        _ => ("file", "bin"),
    }
}

pub(crate) fn audio_container_only(
    path: &Path,
    ext: &str,
    active: impl Fn() -> bool,
) -> Result<bool> {
    let started = std::time::Instant::now();
    let mut file = regular_file(path)?;
    Ok(crate::audio_media::probe(&mut file, ext, &mut || {
        if !active() {
            return Err(Error::AudioCancelled);
        }
        if started.elapsed().as_secs() >= 15 {
            return Err(Error::AudioTimeout);
        }
        Ok(())
    })
    .is_ok_and(|media| !media.has_video && media.track.is_some()))
}

pub(crate) struct PreparedAudio {
    folder: tempfile::TempDir,
    item: Attachment,
    checksum: String,
}

pub(crate) fn safe_name(value: &str) -> String {
    let clean: String = value
        .chars()
        .map(|ch| {
            if ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
            {
                '_'
            } else {
                ch
            }
        })
        .take(220)
        .collect();
    let clean = clean.trim_matches([' ', '.']);
    if clean.is_empty() {
        "attachment".to_owned()
    } else {
        clean.to_owned()
    }
}

fn write_new(path: &Path, mut source: impl Read) -> io::Result<u64> {
    let mut file = OpenOptions::new().create_new(true).write(true).open(path)?;
    let result = io::copy(&mut source, &mut file).and_then(|size| {
        file.flush()?;
        file.sync_all()?;
        Ok(size)
    });
    if result.is_err() {
        drop(file);
        let _ = fs::remove_file(path);
    }
    result
}

pub(crate) fn safe_filename(id: &str, filename: &str) -> Result<()> {
    valid_id(id)?;
    if let Some((stem, ext)) = filename.split_once('.') {
        let alternate = stem
            .strip_prefix(id)
            .and_then(|suffix| suffix.strip_prefix('-'))
            .is_some_and(|suffix| {
                suffix.len() == 64 && suffix.bytes().all(|b| b.is_ascii_hexdigit())
            });
        if (stem == id || alternate)
            && matches!(
                ext,
                "bin"
                    | "png"
                    | "jpg"
                    | "gif"
                    | "webp"
                    | "bmp"
                    | "avif"
                    | "wav"
                    | "flac"
                    | "mp3"
                    | "m4a"
                    | "aac"
                    | "ogg"
                    | "webm"
            )
        {
            return Ok(());
        }
    }
    Err(Error::Invalid)
}

#[cfg(unix)]
pub(crate) fn sync_dir(path: &Path) -> Result<()> {
    File::open(path)?.sync_all()?;
    Ok(())
}

#[cfg(not(unix))]
pub(crate) fn sync_dir(_: &Path) -> Result<()> {
    Ok(())
}

impl Store {
    pub(crate) fn attachment_metadata(&self, id: &str) -> Result<(Attachment, Option<String>)> {
        valid_id(id)?;
        let (item, checksum) = self.db.query_row(
            "SELECT id,name,filename,kind,size,sha256 FROM attachments WHERE id=?1",
            [id],
            |r| {
                Ok((
                    Attachment {
                        id: r.get(0)?,
                        name: r.get(1)?,
                        filename: r.get(2)?,
                        kind: r.get(3)?,
                        size: r.get::<_, i64>(4)? as u64,
                    },
                    r.get::<_, Option<String>>(5)?,
                ))
            },
        )?;
        safe_filename(id, &item.filename)?;
        let media = self.root.join("media");
        directory(&media)?;
        self.storage.protect(id);
        Ok((item, checksum))
    }

    pub fn attachment(&self, id: &str) -> Result<Attachment> {
        let (item, checksum) = self.attachment_metadata(id)?;
        let media = self.root.join("media");
        verify_file(&media.join(&item.filename), item.size, checksum.as_deref())
            .map_err(|_| Error::File)?;
        Ok(item)
    }

    pub fn import_files(&self, paths: &[PathBuf]) -> Result<Vec<Attachment>> {
        let tx = self.db.unchecked_transaction()?;
        let mut batch: Vec<Attachment> = Vec::with_capacity(paths.len());
        for path in paths {
            match self.import_path(path) {
                Ok(item) => batch.push(item),
                Err(error) => {
                    tx.rollback()?;
                    // Only unpublished, fresh UUIDs from this batch are eligible.
                    for item in batch {
                        let _ = fs::remove_file(self.root.join("media").join(item.filename));
                    }
                    return Err(error);
                }
            }
        }
        tx.commit()?;
        Ok(batch)
    }

    pub(crate) fn prepare_audio(
        path: &Path,
        root: &Path,
        active: impl Fn() -> bool,
    ) -> Result<PreparedAudio> {
        let ext = path
            .extension()
            .and_then(|s| s.to_str())
            .ok_or(Error::AudioUnsupported)?;
        let stem = path.file_stem().unwrap_or_default().to_string_lossy();
        let name = format!(
            "{}.m4a",
            safe_name(&stem).chars().take(216).collect::<String>()
        );
        let source = regular_file(path)?;
        Self::stage_audio(root, name, |output| {
            crate::audio_media::normalize(source, &ext.to_ascii_lowercase(), root, output, active)
        })
    }

    pub(crate) fn stage_audio(
        root: &Path,
        name: String,
        encode: impl FnOnce(File) -> Result<File>,
    ) -> Result<PreparedAudio> {
        let id = Uuid::new_v4().to_string();
        let folder = crate::store::transfer::staging_folder(root, &id)?;
        let filename = format!("{id}.m4a");
        let target = folder.path().join(&filename);
        let output = OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&target)?;
        let output = encode(output)?;
        let size = output.metadata()?.len();
        output.sync_all()?;
        let checksum = digest(output)?;
        sync_dir(folder.path())?;
        sync_dir(root)?;
        Ok(PreparedAudio {
            folder,
            item: Attachment {
                id,
                name,
                filename,
                kind: "audio".into(),
                size,
            },
            checksum,
        })
    }

    pub(crate) fn publish_audio(
        &self,
        prepared: PreparedAudio,
        active: impl Fn() -> bool,
    ) -> Result<Attachment> {
        let directory = self.root.join("media");
        self::directory(&directory)?;
        let target = directory.join(&prepared.item.filename);
        if !active() {
            return Err(Error::AudioCancelled);
        }
        // Keep the stage's matching inode until the SQLite insert succeeds.
        // Transfer recovery can identify an orphan after process termination.
        fs::hard_link(
            prepared.folder.path().join(&prepared.item.filename),
            &target,
        )?;
        let result = sync_dir(&directory).and_then(|()| {
            #[cfg(test)]
            crate::tests::checkpoint("audio-import-linked");
            self.record_import(&target, &prepared.item, &prepared.checksum)
        });
        if result.is_err() {
            let unregistered = self
                .db
                .prepare("SELECT 1 FROM attachments WHERE filename=?")
                .and_then(|mut q| q.exists([&prepared.item.filename]))
                .is_ok_and(|exists| !exists);
            if !unregistered || fs::remove_file(&target).is_err() {
                // Leave uncertain publication state to startup recovery.
                let _ = prepared.folder.keep();
            }
        }
        result?;
        Ok(prepared.item)
    }

    fn import_path(&self, path: &Path) -> Result<Attachment> {
        self.import(
            path.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .as_ref(),
            regular_file(path)?,
        )
    }

    pub fn import_bytes(&self, name: &str, bytes: &[u8]) -> Result<Attachment> {
        self.import(name, bytes)
    }

    fn import(&self, name: &str, mut input: impl Read) -> Result<Attachment> {
        let mut header = Vec::with_capacity(32);
        input.by_ref().take(32).read_to_end(&mut header)?;
        if header.is_empty() {
            return Err(Error::Invalid);
        }
        let name = safe_name(name);
        let (mut kind, mut ext) = classification(&name, &header);
        let id = Uuid::new_v4().to_string();
        let directory = self.root.join("media");
        self::directory(&directory)?;
        let staged = directory.join(format!(".{id}.partial"));
        let size = write_new(&staged, header.as_slice().chain(input))?;
        let prepared: Result<_> = (|| {
            #[cfg(test)]
            crate::tests::checkpoint("import-staged");
            // ISO BMFF and EBML signatures only identify a container. Generic
            // imports keep video opaque and preserve genuinely audio-only files.
            if matches!(ext, "m4a" | "webm") && !audio_container_only(&staged, ext, || true)? {
                (kind, ext) = ("file", "bin");
            }
            let checksum = digest(regular_file(&staged)?)?;
            let filename = format!("{id}.{ext}");
            let target = directory.join(&filename);
            fs::rename(&staged, &target)?;
            Ok((checksum, filename, target))
        })();
        if prepared.is_err() {
            let _ = fs::remove_file(&staged);
        }
        let (checksum, filename, target) = prepared?;
        let item = Attachment {
            id,
            name,
            filename,
            kind: kind.to_owned(),
            size,
        };
        let result = sync_dir(&directory).and_then(|()| {
            #[cfg(test)]
            crate::tests::checkpoint("import-renamed");
            self.record_import(&target, &item, &checksum)
        });
        if result.is_err() {
            let _ = fs::remove_file(&target);
        }
        result?;
        Ok(item)
    }

    fn record_import(&self, target: &Path, item: &Attachment, checksum: &str) -> Result<()> {
        verify_file(target, item.size, Some(checksum))?;
        self.db.execute(
            "INSERT INTO attachments VALUES (?1,?2,?3,?4,?5,?6)",
            params![
                item.id,
                item.name,
                item.filename,
                item.kind,
                i64::try_from(item.size).map_err(|_| Error::TooLarge)?,
                checksum
            ],
        )?;
        Ok(())
    }

    pub fn export_file(&self, id: &str, target: &Path) -> Result<()> {
        let source = self.root.join("media").join(self.attachment(id)?.filename);
        self.write_export(target, regular_file(&source)?)
    }

    pub fn write_export(&self, target: &Path, contents: impl Read) -> Result<()> {
        let target = self.export_target(target)?;
        let parent = target.parent().ok_or(Error::Invalid)?;
        let staged = parent.join(format!(".plumb-{}.partial", Uuid::new_v4()));
        write_new(&staged, contents)?;
        if let Err(error) = fs::rename(&staged, &target) {
            let _ = fs::remove_file(&staged);
            return Err(error.into());
        }
        Ok(())
    }

    pub(crate) fn export_target(&self, target: &Path) -> Result<PathBuf> {
        let parent = target.parent().ok_or(Error::Invalid)?.canonicalize()?;
        if parent.starts_with(self.root.canonicalize()?) {
            return Err(Error::Invalid);
        }
        Ok(parent.join(target.file_name().ok_or(Error::Invalid)?))
    }

    pub fn write_note_download(
        &self,
        folder: &Path,
        filename: &str,
        bytes: &[u8],
    ) -> Result<PathBuf> {
        let parent = folder.canonicalize()?;
        if parent.starts_with(self.root.canonicalize()?)
            || Path::new(filename)
                .file_name()
                .and_then(|name| name.to_str())
                != Some(filename)
        {
            return Err(Error::Invalid);
        }
        let stem = filename.strip_suffix(".md").ok_or(Error::Invalid)?;
        for sequence in 0..=u32::MAX {
            let target = if sequence == 0 {
                parent.join(filename)
            } else {
                parent.join(format!("{stem} ({sequence}).md"))
            };
            match write_new(&target, bytes) {
                Ok(_) => return Ok(target),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => continue,
                Err(error) => return Err(error.into()),
            }
        }
        Err(Error::File)
    }

    pub fn backup(&self, parent: &Path) -> Result<PathBuf> {
        directory(parent)?;
        let parent = parent.canonicalize()?;
        if parent.starts_with(self.root.canonicalize()?) {
            return Err(Error::Invalid);
        }
        let id = Uuid::new_v4();
        let name = format!("Plumb-{id}");
        let stage = parent.join(format!(".{name}.partial"));
        fs::create_dir(&stage)?;
        let result = (|| {
            let media = stage.join("media");
            fs::create_dir(&media)?;
            let database = stage.join("plumb.sqlite3");
            self.db
                .backup("main", &database, None::<fn(rusqlite::backup::Progress)>)?;
            let mut snapshot = Connection::open(&database)?;
            snapshot.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; DELETE FROM calendar_imports WHERE state<>'completed';
            UPDATE calendar_imports SET source=NULL,fingerprint='' WHERE source IS NOT NULL;
            DELETE FROM ics_credentials;
            DELETE FROM dav_credentials;
            DELETE FROM dav_chat_policy;
            DELETE FROM chat_dav_scope;
            DELETE FROM dav_windows;
            UPDATE dav_accounts SET handle=NULL,retry=0,catalog_due=0;
            UPDATE dav_accounts SET problem='credentials' WHERE problem IS NOT 'revoked';
            DELETE FROM dav_denials;
            UPDATE dav_writes SET phase='failed',problem='interrupted' WHERE phase='prepared';
            UPDATE dav_writes SET phase='unknown' WHERE phase='sent';
            UPDATE dav_writes SET restored=1,locator_saved=0;
            UPDATE ics_subscriptions SET fingerprint=lower(hex(randomblob(32))) WHERE fingerprint IN (SELECT hash FROM legacy_links);
            DELETE FROM legacy_links;
            UPDATE ics_subscriptions SET handle=NULL,etag=NULL,modified=NULL,problem='credentials';
            VACUUM;")?;
            crate::store::check_database(&snapshot, true)?;
            let tx = snapshot.transaction()?;
            validate_library(&tx)?;
            // Enumerate the actual snapshot, including files used only by history.
            copy_media(&tx, &self.root.join("media"), &media)?;
            tx.commit()?;
            drop(snapshot);
            OpenOptions::new().write(true).open(&database)?.sync_all()?;
            write_new(
                &stage.join("plumb.sha256"),
                digest(regular_file(&database)?)?.as_bytes(),
            )?;
            sync_dir(&media)?;
            sync_dir(&stage)?;
            #[cfg(test)]
            crate::tests::checkpoint("backup");
            let target = parent.join(name);
            fs::rename(&stage, &target)?;
            sync_dir(&parent)?;
            Ok(target)
        })();
        if result.is_err() {
            let _ = fs::remove_dir_all(&stage);
        }
        result
    }

    pub fn restore(&mut self, source: &Path) -> Result<()> {
        directory(source)?;
        let source = source.canonicalize()?;
        if source.starts_with(self.root.canonicalize()?)
            || source
                .file_name()
                .is_some_and(|name| name.to_string_lossy().ends_with(".partial"))
        {
            return Err(Error::Backup);
        }
        directory(&source.join("media"))?;
        for suffix in ["-wal", "-shm", "-journal"] {
            if source
                .join(format!("plumb.sqlite3{suffix}"))
                .symlink_metadata()
                .is_ok()
            {
                return Err(Error::Backup);
            }
        }
        // Validate and ATTACH the very same private, closed snapshot. Neither
        // SQLite sidecars nor changes at the selected path can change the input.
        let path = self
            .root
            .join(format!(".restore-{}.partial", Uuid::new_v4()));
        write_new(&path, regular_file(&source.join("plumb.sqlite3"))?)?;
        let result = self.restore_snapshot(&source, &path);
        if result.is_ok() {
            self.storage.restored();
        }
        let _ = fs::remove_file(path);
        result
    }

    fn restore_snapshot(&mut self, source: &Path, path: &Path) -> Result<()> {
        let backup = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
        backup.execute_batch("PRAGMA trusted_schema=OFF;")?;
        let version: i64 = backup.pragma_query_value(None, "user_version", |r| r.get(0))?;
        if !(2..=MIGRATIONS.len() as i64).contains(&version) {
            return Err(Error::Backup);
        }
        if version >= 11 {
            let checksum = regular_file(&source.join("plumb.sha256")).map_err(|_| Error::Backup)?;
            let mut value = String::new();
            checksum.take(65).read_to_string(&mut value)?;
            if value != digest(regular_file(path)?)? {
                return Err(Error::Backup);
            }
        }
        crate::store::check_database(&backup, true).map_err(|_| Error::Backup)?;
        validate_layout(&backup, version as usize)?;
        let media = self.root.join("media");
        if version >= 11
            && backup
                .prepare("SELECT 1 FROM attachments WHERE sha256 IS NULL")?
                .exists([])?
        {
            return Err(Error::Backup);
        }
        drop(backup);
        self.db.execute(
            "ATTACH DATABASE ?1 AS restored",
            [path.to_string_lossy().as_ref()],
        )?;
        let result = (|| {
            let tx = self
                .db
                .transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute_batch("PRAGMA defer_foreign_keys=ON; PRAGMA trusted_schema=OFF;")?;
            // The local FTS triggers need SQLite's standard virtual-table access.
            // Stage only plain tables from the source with trusted_schema disabled.
            for table in TABLES {
                if !backup_has_table(version, table) {
                    continue;
                }
                tx.execute_batch(&format!(
                    "CREATE TEMP TABLE restore_{table} AS SELECT * FROM restored.{table} ORDER BY rowid;"
                ))?;
                if version == 12 && *table == "audio_jobs" {
                    tx.execute_batch("ALTER TABLE temp.restore_audio_jobs ADD COLUMN superseded INTEGER NOT NULL DEFAULT 0;")?;
                }
                if version < 11 && *table == "attachments" {
                    tx.execute_batch(
                        "ALTER TABLE temp.restore_attachments ADD COLUMN sha256 TEXT;",
                    )?;
                }
                if version < 9 && *table == "folder_preferences" {
                    tx.execute_batch("ALTER TABLE temp.restore_folder_preferences ADD COLUMN meeting_notes INTEGER NOT NULL DEFAULT 0;")?;
                }
                if version < 6 && *table == "calendars" {
                    tx.execute_batch("ALTER TABLE temp.restore_calendars ADD COLUMN color TEXT NOT NULL DEFAULT 'blue';ALTER TABLE temp.restore_calendars ADD COLUMN description TEXT NOT NULL DEFAULT '';")?;
                }
                if version < 6 && *table == "events" {
                    tx.execute_batch("ALTER TABLE temp.restore_events ADD COLUMN details TEXT NOT NULL DEFAULT '{}';")?;
                }
                if version < 8 && *table == "events" {
                    tx.execute_batch("ALTER TABLE temp.restore_events ADD COLUMN time_zone TEXT;")?;
                }
                if version < 5 && *table == "folders" {
                    tx.execute_batch("ALTER TABLE temp.restore_folders ADD COLUMN area TEXT NOT NULL DEFAULT 'notes';")?;
                }
                if version < 4 && matches!(*table, "notes" | "note_versions") {
                    tx.execute_batch(&format!(
                        "ALTER TABLE temp.restore_{table} ADD COLUMN wiki_bindings TEXT NOT NULL DEFAULT '[]';"
                    ))?;
                }
                if version < 7 && *table == "notes" {
                    tx.execute_batch("ALTER TABLE temp.restore_notes ADD COLUMN checklist TEXT NOT NULL DEFAULT '[]';ALTER TABLE temp.restore_notes ADD COLUMN task_epoch INTEGER NOT NULL DEFAULT 0;")?;
                }
                if version < 28 && *table == "notes" {
                    tx.execute_batch(
                        "ALTER TABLE temp.restore_notes ADD COLUMN created_at TEXT;
                         ALTER TABLE temp.restore_notes ADD COLUMN modified_at TEXT;",
                    )?;
                }
            }
            tx.execute_batch(
                "PRAGMA trusted_schema=ON; DELETE FROM note_search;
            CREATE TEMP TABLE live_privacy AS SELECT * FROM memory_state;
            CREATE TEMP TABLE forgotten AS SELECT marker FROM memory_suppression;",
            )?;
            tx.execute_batch("UPDATE calendar_epoch SET value=lower(hex(randomblob(16)));DELETE FROM legacy_links;DELETE FROM dav_windows;")?;
            if version == 23 {
                tx.execute_batch("ALTER TABLE temp.restore_dav_accounts ADD COLUMN catalog_due INTEGER DEFAULT 0;
                    ALTER TABLE temp.restore_dav_accounts ADD COLUMN catalog_generation INTEGER DEFAULT 0;
                    ALTER TABLE temp.restore_dav_accounts ADD COLUMN catalog_failures INTEGER DEFAULT 0;
                    ALTER TABLE temp.restore_dav_accounts ADD COLUMN access_epoch TEXT;
                    ALTER TABLE temp.restore_dav_calendars ADD COLUMN last_success INTEGER;
                    ALTER TABLE temp.restore_dav_calendars ADD COLUMN access_epoch TEXT;")?;
            }
            if version >= 23 {
                tx.execute_batch(
                    "UPDATE temp.restore_dav_accounts SET handle=NULL,
                   problem=iif(problem='revoked','revoked','credentials'),
                   revision=lower(hex(randomblob(16))),retry=0,catalog_due=0;
                   UPDATE temp.restore_dav_calendars SET retry=0;",
                )?;
            }
            if version == 22 {
                tx.execute_batch("UPDATE temp.restore_calendar_imports SET fingerprint=''
              WHERE source IS NOT NULL OR fingerprint IN (SELECT fingerprint FROM temp.restore_ics_subscriptions)
              OR json_extract(result,'$.calendarId') IN (SELECT calendar_id FROM temp.restore_ics_subscriptions);
             UPDATE temp.restore_ics_subscriptions SET fingerprint=lower(hex(randomblob(32)));")?;
            }
            if version == 21 {
                tx.execute_batch(
                    "ALTER TABLE temp.restore_calendar_imports ADD COLUMN source TEXT;",
                )?;
            }
            if version >= 22 {
                tx.execute_batch("UPDATE temp.restore_ics_subscriptions SET handle=NULL,etag=NULL,modified=NULL,problem='credentials';
                UPDATE temp.restore_calendar_imports SET source=NULL;")?;
            }
            if version >= 21 {
                tx.execute("DELETE FROM temp.restore_calendar_imports WHERE state<>'completed' OR body IS NOT NULL OR document IS NOT NULL",[])?;
            }
            tx.execute_batch(crate::store::caldav::INTERRUPT)?;
            tx.execute_batch("UPDATE main.dav_writes SET restored=1;")?;
            if version >= 25 {
                // A portable receipt never grants dispatch. Keep local evidence
                // even if the backup predates the entire operation.
                tx.execute_batch("INSERT INTO main.dav_writes SELECT * FROM restored.dav_writes WHERE true
                    ON CONFLICT(request) DO UPDATE SET phase='unconfirmed',problem='unconfirmed'
                    WHERE dav_writes.payload<>excluded.payload OR
                    (dav_writes.phase='failed' AND excluded.attempts>0 AND excluded.phase<>'failed');
                    UPDATE main.dav_writes SET restored=1;
                    UPDATE main.dav_writes SET phase='failed',problem='interrupted' WHERE phase='prepared';
                    UPDATE main.dav_writes SET phase='unknown',due=max(due,unixepoch()+30) WHERE phase='sent';")?;
            }
            tx.execute_batch("DELETE FROM main.dav_chat_policy; DELETE FROM main.chat_dav_scope;")?;
            for table in TABLES.iter().rev() {
                tx.execute_batch(&format!("DELETE FROM main.{table};"))?;
            }
            for table in TABLES {
                if !backup_has_table(version, table) {
                    continue;
                }
                if version == 2 && *table == "tasks" {
                    tx.execute_batch(
                        "INSERT INTO main.tasks(id,workspace_id,board_id,title,status,due_day,recurrence,repeat_anchor,next_generated)
                         SELECT id,workspace_id,board_id,title,status,due_day,recurrence,
                             CASE WHEN recurrence IS NOT NULL THEN due_day END,
                             (recurrence IS NOT NULL AND status='done') FROM temp.restore_tasks;
                         DROP TABLE temp.restore_tasks;",
                    )?;
                } else {
                    tx.execute_batch(&format!("INSERT INTO main.{table} SELECT * FROM temp.restore_{table} ORDER BY rowid; DROP TABLE temp.restore_{table};"))?;
                }
            }
            if version >= 23 {
                // Older backups cannot undo later locally observed withdrawals.
                // Reapply through the same triggers that retire slots on live loss.
                tx.execute_batch("UPDATE dav_accounts SET access_epoch=lower(hex(randomblob(16)))
                    WHERE problem='revoked' AND access_epoch IS NULL;
                  UPDATE dav_calendars SET access_epoch=lower(hex(randomblob(16))) WHERE NOT available AND access_epoch IS NULL;
                  INSERT INTO dav_denials
                    SELECT a.provider,a.identity,c.collection,c.access_epoch
                    FROM dav_calendars c JOIN dav_accounts a ON c.account_id=a.id WHERE c.access_epoch IS NOT NULL
                    UNION ALL SELECT provider,identity,'',access_epoch
                    FROM dav_accounts WHERE access_epoch IS NOT NULL
                    -- Epochs from independent libraries are unordered. Neither
                    -- branch may reauthorize the other after a divergent restore.
                    ON CONFLICT(provider,identity,collection) DO UPDATE SET epoch=lower(hex(randomblob(16)))
                      WHERE epoch<>excluded.epoch;
                  UPDATE dav_accounts SET problem='revoked',access_epoch=coalesce(
                    (SELECT epoch FROM dav_denials n WHERE n.provider=dav_accounts.provider
                     AND n.identity=dav_accounts.identity AND n.collection=''),lower(hex(randomblob(16))))
                  WHERE problem='revoked' OR EXISTS(SELECT 1 FROM dav_denials n
                   WHERE n.provider=dav_accounts.provider AND n.identity=dav_accounts.identity AND n.collection=''
                   AND n.epoch IS NOT dav_accounts.access_epoch);
                  UPDATE dav_calendars SET available=0,access_epoch=coalesce(
                    (SELECT epoch FROM dav_denials n JOIN dav_accounts a USING(provider,identity)
                     WHERE a.id=dav_calendars.account_id AND n.collection=dav_calendars.collection),
                     lower(hex(randomblob(16)))) WHERE NOT available OR EXISTS(
                   SELECT 1 FROM dav_denials n JOIN dav_accounts a USING(provider,identity)
                   WHERE a.id=dav_calendars.account_id AND n.collection=dav_calendars.collection
                   AND n.epoch IS NOT dav_calendars.access_epoch);")?;
            }
            if version < 17 {
                tx.execute("INSERT INTO memory_state(id) VALUES(1)", [])?;
            }
            // Never authorize an older snapshot from its own enabled flag.
            // Carry forward local tombstones, even across a legacy restore.
            tx.execute_batch("
              INSERT OR IGNORE INTO memory_suppression SELECT marker FROM temp.forgotten;
              DELETE FROM memory_facts WHERE ('!'||(SELECT library FROM memory_state)||id) IN (SELECT marker FROM temp.forgotten)
                AND NOT EXISTS(SELECT 1 FROM memory_state JOIN temp.live_privacy USING(library,stamp));
              -- Even an empty old snapshot may contain a pending remember
              -- request. It cannot confer fresh consent after a later clear.
              UPDATE memory_state
                SET restored=EXISTS(SELECT 1 FROM memory_facts),
                    enabled=enabled AND NOT EXISTS(SELECT 1 FROM memory_facts)
                            AND NOT EXISTS(SELECT 1 FROM temp.live_privacy WHERE enabled=0),
                    generation=max(generation,(SELECT generation FROM temp.live_privacy))+1
                WHERE NOT EXISTS(SELECT 1 FROM temp.live_privacy l
                                 WHERE l.library=memory_state.library AND l.stamp=memory_state.stamp);
              UPDATE memory_state SET stamp=lower(hex(randomblob(16)));
              DROP TABLE temp.live_privacy;
              DROP TABLE temp.forgotten;")?;
            if !tx
                .prepare("SELECT 1 FROM memory_state WHERE id=1")?
                .exists([])?
            {
                return Err(crate::model::Error::Invalid);
            }
            if version < 8 {
                tx.execute_batch("INSERT INTO meeting_notes SELECT id,note_id FROM events WHERE note_id IS NOT NULL;UPDATE events SET note_id=NULL;")?;
            }
            #[cfg(test)]
            crate::tests::checkpoint("restore-rows");
            // A backup may predate a paid submission in the live library.
            // Retire all old worker tickets and never dispatch from a backup.
            tx.execute_batch(
                "UPDATE audio_jobs SET run=lower(hex(randomblob(16))),
                status=CASE WHEN status='ready' THEN 'ready' WHEN provider='TINYASR' THEN 'paused' ELSE 'uncertain' END,
                error=CASE WHEN error IN ('REVIEW','COPY_ONLY') THEN 'COPY_ONLY' WHEN status='ready' THEN 'RESTORED' ELSE error END
                WHERE status NOT IN ('done','applied');
                UPDATE chat_speech_jobs SET run=lower(hex(randomblob(16))),
                status=CASE WHEN provider='TINYASR' THEN 'paused' ELSE 'uncertain' END
                WHERE status<>'done';",
            )?;
            if version < 13 {
                tx.execute("INSERT INTO chat_settings(id) VALUES(1)", [])?;
            }
            tx.execute_batch(crate::store::INTERRUPT_CHAT)?;
            validate_library(&tx)?;
            copy_media(&tx, &source.join("media"), &media)?;
            sync_dir(&media)?;
            #[cfg(test)]
            crate::tests::checkpoint("restore-before");
            crate::store::check_database(&tx, true)?;
            tx.commit()?;
            #[cfg(test)]
            crate::tests::checkpoint("restore-after");
            Ok(())
        })();
        // A post-commit cleanup failure must not revive the pre-restore editor.
        let cleanup = self
            .db
            .execute_batch("PRAGMA trusted_schema=ON; DETACH DATABASE restored;");
        if result.is_err() {
            cleanup?;
        }
        result
    }
}

pub(crate) fn validate_restored_wiki_bindings(tx: &rusqlite::Transaction<'_>) -> Result<()> {
    let mut statement = tx.prepare(
        "SELECT workspace_id, markdown, wiki_bindings,id FROM notes WHERE wiki_bindings <> '[]'
         UNION ALL
         SELECT n.workspace_id, v.markdown, v.wiki_bindings,n.id
           FROM note_versions v JOIN notes n ON n.id=v.note_id WHERE v.wiki_bindings <> '[]'",
    )?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        let workspace: String = row.get(0)?;
        let markdown: String = row.get(1)?;
        let value: String = row.get(2)?;
        let bindings: Vec<WikiBinding> = serde_json::from_str(&value).map_err(|_| Error::Backup)?;
        let encoded = serialize_wiki_bindings(
            tx,
            &workspace,
            &row.get::<_, String>(3)?,
            &markdown,
            bindings,
        )
        .map_err(|_| Error::Backup)?;
        // Restore must not silently accept the stale-editor conversion. The
        // archived JSON itself has to contain canonical, scoped bindings.
        let parse =
            |text: &str| serde_json::from_str::<serde_json::Value>(text).map_err(|_| Error::Backup);
        if parse(&encoded)? != parse(&value)? {
            return Err(Error::Backup);
        }
    }
    Ok(())
}

fn validate_payloads(db: &Connection) -> Result<()> {
    // SQLite permits invalid UTF-8 even in STRICT TEXT columns. Check the
    // actual bytes before publishing a backup or committing replacement rows.
    for table in TABLES {
        let mut statement = db.prepare(&format!("SELECT * FROM main.{table}"))?;
        let columns = statement.column_count();
        let mut rows = statement.query([])?;
        while let Some(row) = rows.next()? {
            for index in 0..columns {
                if let rusqlite::types::ValueRef::Text(bytes) = row.get_ref(index)? {
                    std::str::from_utf8(bytes).map_err(|_| Error::Backup)?;
                }
            }
        }
    }
    crate::ai::chat::files::validate(db).map_err(|_| Error::Backup)?;
    crate::store::validate_workspaces(db)?;
    crate::store::ics::validate_backup(db)?;
    let mut ids = db.prepare(
        "SELECT id FROM notes UNION ALL SELECT id FROM folders
         UNION ALL SELECT id FROM calendars UNION ALL SELECT id FROM events
         UNION ALL SELECT id FROM ics_items UNION ALL SELECT id FROM ics_files UNION ALL SELECT id FROM calendar_imports
         UNION ALL SELECT id FROM meeting_series UNION ALL SELECT id FROM kanban_columns
         UNION ALL SELECT id FROM chat_conversations UNION ALL SELECT id FROM chat_turns
         UNION ALL SELECT id FROM chat_runs UNION ALL SELECT answer_id FROM chat_runs
         UNION ALL SELECT id FROM memory_facts UNION ALL SELECT operation FROM chat_saves",
    )?;
    for id in ids.query_map([], |row| row.get::<_, String>(0))? {
        valid_id(&id?)?;
    }
    let mut days = db.prepare(
        "SELECT day FROM notes WHERE day IS NOT NULL UNION ALL SELECT slot FROM meeting_slots UNION ALL SELECT until_date FROM ics_items WHERE until_date IS NOT NULL",
    )?;
    for day in days.query_map([], |row| row.get::<_, String>(0))? {
        crate::store::valid_day(db, &day?)?;
    }
    let mut events = db.prepare("SELECT start,end,all_day FROM events")?;
    let mut rows = events.query([])?;
    while let Some(row) = rows.next()? {
        crate::store::valid_interval(
            db,
            &row.get::<_, String>(0)?,
            &row.get::<_, String>(1)?,
            row.get(2)?,
        )?;
    }
    Ok(())
}

fn validate_library(tx: &rusqlite::Transaction<'_>) -> Result<()> {
    let invalid = "SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM settings WHERE id=1)
        OR NOT EXISTS(SELECT 1 FROM memory_state WHERE id=1)
        OR EXISTS(SELECT 1 FROM memory_facts f WHERE
          NOT EXISTS(SELECT 1 FROM memory_origins o WHERE o.fact=f.id)
          OR NOT EXISTS(SELECT 1 FROM memory_changes c WHERE c.fact=f.id AND c.revision=f.revision
            AND c.body=f.body AND c.dependencies=f.dependencies AND c.attributes=f.attributes)
          OR EXISTS(SELECT 1 FROM json_each(f.attributes) WHERE key NOT IN ('actor','subject','deadline','status')
            OR type<>'text' OR length(value) NOT BETWEEN 1 AND 300)
          OR EXISTS(SELECT 1 FROM json_each(f.dependencies) WHERE type<>'object' OR (value->>'spaceId') IS NOT f.space
            OR coalesce(value->>'kind','') NOT IN ('note','journal') OR json_type(value,'$.revision') IS NOT 'integer'
            OR json_type(value,'$.id') IS NOT 'text'))
        OR NOT EXISTS(SELECT 1 FROM chat_settings WHERE id=1)
        OR NOT EXISTS(SELECT 1 FROM workspaces)
        OR EXISTS(SELECT 1 FROM notes WHERE revision<0 OR task_epoch<0)
        OR EXISTS(SELECT 1 FROM note_versions v JOIN notes n ON n.id=v.note_id WHERE v.revision<0 OR v.revision>=n.revision)";
    if tx.prepare(invalid)?.exists([])? {
        return Err(Error::Backup);
    }
    validate_payloads(tx).map_err(|_| Error::Backup)?;
    crate::store::validate_task_metadata(tx)?;
    crate::store::meetings::validate_links(tx)?;
    crate::store::tree::validate_restored_tree(tx)?;
    crate::store::tree::validate_aliases(tx)?;
    validate_restored_wiki_bindings(tx)
}

// Restore uses positional INSERTs. A table with swapped TEXT columns
// could otherwise pass integrity_check and silently exchange title and body.
pub(crate) fn validate_layout(db: &Connection, version: usize) -> Result<()> {
    let schema = Connection::open_in_memory()?;
    for migration in &MIGRATIONS[..version] {
        schema.execute_batch(migration)?;
    }
    let columns = |db: &Connection, table: &str| -> Result<String> {
        let sql = "SELECT group_concat(name,',' ORDER BY cid) FROM pragma_table_xinfo(?1)
            WHERE hidden=0 AND EXISTS(SELECT 1 FROM pragma_table_list WHERE schema='main' AND name=?1 AND type='table' AND strict=1)";
        db.query_row(sql, [table], |row| row.get(0))
            .map_err(|_| Error::Backup)
    };
    for table in TABLES {
        if backup_has_table(version as i64, table)
            && columns(&schema, table)? != columns(db, table)?
        {
            return Err(Error::Backup);
        }
    }
    Ok(())
}

fn copy_media(db: &Connection, source: &Path, target: &Path) -> Result<()> {
    directory(source)?;
    directory(target)?;
    let mut rows =
        db.prepare("SELECT id,filename,size,sha256 FROM main.attachments ORDER BY id")?;
    let mut rows = rows.query([])?;
    let mut updates = Vec::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        let filename: String = row.get(1)?;
        let size = u64::try_from(row.get::<_, i64>(2)?).map_err(|_| Error::Backup)?;
        let expected: Option<String> = row.get(3)?;
        safe_filename(&id, &filename)?;
        let path = source.join(&filename);
        let hash = verify_file(&path, size, expected.as_deref())?;
        let mut destination = target.join(&filename);
        // Keep the old file untouched until (and after) commit. A checksummed
        // backup can repair corrupt live media without reusing the damaged path.
        if expected.is_some() && destination.symlink_metadata().is_ok() {
            regular_file(&destination)?;
            if verify_file(&destination, size, Some(&hash)).is_ok() {
                continue;
            }
            let extension = filename.rsplit_once('.').ok_or(Error::Backup)?.1;
            destination = target.join(format!("{id}-{hash}.{extension}"));
        }
        if destination.symlink_metadata().is_ok() {
            verify_file(&destination, size, Some(&hash)).map_err(|_| Error::Conflict)?;
        } else {
            let staged = target.join(format!(".{id}.{}.partial", Uuid::new_v4()));
            write_new(&staged, regular_file(&path)?)?;
            let result = verify_file(&staged, size, Some(&hash))
                .and_then(|_| Ok(fs::rename(&staged, &destination)?));
            if let Err(error) = result {
                let _ = fs::remove_file(&staged);
                return Err(error);
            }
        }
        let managed = destination
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or(Error::Backup)?;
        if expected.is_none() || managed != filename {
            updates.push((id, hash, managed.to_owned()));
        }
    }
    for (id, hash, filename) in updates {
        db.execute(
            "UPDATE main.attachments SET sha256=?2,filename=?3 WHERE id=?1",
            params![id, hash, filename],
        )?;
    }
    Ok(())
}

pub fn read_ics(path: &Path) -> Result<String> {
    const LIMIT: u64 = 32 * 1024 * 1024;
    let mut bytes = Vec::new();
    regular_file(path)?
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > LIMIT {
        return Err(Error::TooLarge);
    }
    String::from_utf8(bytes).map_err(|_| Error::Invalid)
}
