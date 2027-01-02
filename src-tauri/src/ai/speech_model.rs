//! Device-local resources. Only the pinned upstream archives can reach the model parser.
use super::{speech_settings::Language, transport, Error, Result};
use crate::media;
use flate2::read::GzDecoder;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{BufReader, Read, Write},
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard,
    },
    time::{Duration, SystemTime},
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

pub(super) const REVISION: &str = "1aeee83863b9fd795a8b994965d379735dfdab67";
const BASE: &str = "https://raw.githubusercontent.com/dkaraush/tinyasr";
pub(super) const PACK: &str = "en-ru-uk-v10";
const REQUIRED_API: u32 = 10;
const TOTAL_BYTES: u64 = FILES[0].download + FILES[1].download + FILES[2].download;
const STAGING: &str = "staging";
const MAX_SAMPLES: usize = tinyasr::SAMPLE_RATE as usize * 60;

struct Artifact {
    name: &'static str,
    download: u64,
    sha: &'static str,
    size: u64,
    unpacked_sha: &'static str,
}

const FILES: [Artifact; 3] = [
    Artifact {
        name: "en-ru-uk.tzf",
        download: 33_400_935,
        sha: "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53",
        size: 38_257_705,
        unpacked_sha: "78ab8bfdf294829dcc804ec9403283bb9ce4e69483ea59812c49ea5934b7ee69",
    },
    Artifact {
        name: "silero_vad.onnx",
        download: 1_936_861,
        sha: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
        size: 2_204_103,
        unpacked_sha: "f6f4407b41e05e277e7f5cfd9b9ae957b1dfe763c6076a934734c0b448e09b31",
    },
    Artifact {
        name: "tinylid.bin",
        download: 3_878_012,
        sha: "3c5a84e8ef21c8245f07a9fe1f3ea2c0bf1366b2a2db7ecc26668d491ecf8e79",
        size: 4_443_098,
        unpacked_sha: "fd4535843d26625a3267b5ca269e145007c62188da718672930bb409653e64bc",
    },
];

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) enum Phase {
    Absent,
    Downloading,
    Preparing,
    Installed,
    Error,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub(super) enum Failure {
    Offline,
    Download,
    Corrupt,
    Storage,
    Interrupted,
}

type InstallResult<T> = std::result::Result<T, Failure>;

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Snapshot {
    pub status: Phase,
    downloaded_bytes: u64,
    total_bytes: u64,
    error: Option<Failure>,
    in_use: bool,
}

#[derive(Default)]
struct Operation {
    install: Option<Arc<AtomicBool>>,
    downloaded: u64,
    preparing: bool,
    error: Option<Failure>,
    activation_failed: bool,
    verified: Option<[SystemTime; 3]>,
    inspected: bool,
}

pub(super) struct Installer {
    _permit: OwnedSemaphorePermit,
    stop: Arc<AtomicBool>,
}

pub(super) struct LocalModel {
    root: PathBuf,
    state: Mutex<Operation>,
    gate: Arc<Semaphore>,
}

impl LocalModel {
    pub(super) fn new(root: PathBuf) -> Self {
        Self {
            root,
            state: Mutex::new(Operation::default()),
            gate: Arc::new(Semaphore::new(1)),
        }
    }

    fn lock(&self) -> Result<MutexGuard<'_, Operation>> {
        self.state.lock().map_err(|_| Error::Storage)
    }

    fn initialize(&self) -> InstallResult<()> {
        fs::create_dir_all(&self.root).map_err(|_| Failure::Storage)?;
        media::directory(&self.root).map_err(|_| Failure::Storage)
    }

    fn cleanup(&self, name: &str) -> InstallResult<bool> {
        let path = self.root.join(name);
        match path.symlink_metadata() {
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
            Err(_) => Err(Failure::Storage),
            Ok(_) => {
                media::directory(&self.root).map_err(|_| Failure::Storage)?;
                media::directory(&path).map_err(|_| Failure::Storage)?;
                fs::remove_dir_all(path).map_err(|_| Failure::Storage)?;
                Ok(true)
            }
        }
    }

    fn inspect(&self, state: &mut Operation) -> InstallResult<bool> {
        match self.root.symlink_metadata() {
            Ok(_) => media::directory(&self.root).map_err(|_| Failure::Storage)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(_) => return Err(Failure::Storage),
        }
        if !state.inspected {
            state.inspected = true;
            if self.cleanup(STAGING)? {
                state.error = Some(Failure::Interrupted);
            }
        }
        let path = self.root.join(PACK);
        match path.symlink_metadata() {
            Ok(_) => media::directory(&path).map_err(|_| Failure::Corrupt)?,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(false),
            Err(_) => return Err(Failure::Storage),
        }
        let stamps = timestamps(&path)?;
        if state.verified != Some(stamps) {
            for f in &FILES {
                media::verify_file(&path.join(f.name), f.size, Some(f.unpacked_sha))
                    .map_err(|_| Failure::Corrupt)?;
            }
            if timestamps(&path)? != stamps {
                return Err(Failure::Corrupt);
            }
            state.verified = Some(stamps);
        }
        Ok(true)
    }

    pub(super) fn snapshot(&self) -> Result<Snapshot> {
        let mut state = self.lock()?;
        let in_use = self.gate.available_permits() == 0 && state.install.is_none();
        let status = if state.install.is_some() {
            if state.preparing {
                Phase::Preparing
            } else {
                Phase::Downloading
            }
        } else {
            match self.inspect(&mut state) {
                Ok(true) if state.error != Some(Failure::Corrupt) => Phase::Installed,
                Ok(_) if state.error.is_none() => Phase::Absent,
                Ok(_) => Phase::Error,
                Err(error) => {
                    if !matches!(
                        state.error,
                        Some(Failure::Offline | Failure::Download | Failure::Storage)
                    ) {
                        state.error = Some(error);
                    }
                    Phase::Error
                }
            }
        };
        Ok(Snapshot {
            status,
            downloaded_bytes: if status == Phase::Installed {
                TOTAL_BYTES
            } else {
                state.downloaded
            },
            total_bytes: TOTAL_BYTES,
            error: if status == Phase::Installed && state.activation_failed {
                Some(Failure::Storage)
            } else {
                (status == Phase::Error).then_some(state.error).flatten()
            },
            in_use,
        })
    }

    pub(super) fn start(&self) -> Result<Option<Installer>> {
        let _permit = self
            .gate
            .clone()
            .try_acquire_owned()
            .map_err(|_| Error::Busy)?;
        if self.snapshot()?.status == Phase::Installed {
            return Ok(None);
        }
        self.initialize().map_err(|_| Error::Storage)?;
        self.cleanup(STAGING).map_err(|_| Error::Storage)?;
        let stop = Arc::new(AtomicBool::new(false));
        let mut state = self.lock()?;
        state.install = Some(stop.clone());
        state.preparing = false;
        state.downloaded = 0;
        state.error = None;
        state.activation_failed = false;
        Ok(Some(Installer { _permit, stop }))
    }

    pub(super) fn cancel(&self) -> Result<()> {
        if let Some(stop) = &self.lock()?.install {
            stop.store(true, Ordering::Release);
        }
        Ok(())
    }

    pub(super) fn record_activation(&self, result: &Result<()>) -> Result<()> {
        self.lock()?.activation_failed = result.is_err();
        Ok(())
    }

    pub(super) fn remove(&self) -> Result<()> {
        let _permit = self.gate.try_acquire().map_err(|_| Error::Busy)?;
        let mut state = self.lock()?;
        self.cleanup(PACK).map_err(|_| Error::Storage)?;
        self.cleanup(STAGING).map_err(|_| Error::Storage)?;
        *state = Operation::default();
        Ok(())
    }

    pub(super) async fn download(&self, installer: &Installer) -> InstallResult<()> {
        let wait_for_cancel = async {
            while !installer.stop.load(Ordering::Acquire) {
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
            Err(Failure::Interrupted)
        };
        tokio::select! {
            biased;
            result = wait_for_cancel => result,
            result = self.download_all() => result,
        }
    }

    async fn download_all(&self) -> InstallResult<()> {
        let staging = self.root.join(STAGING);
        fs::create_dir(&staging).map_err(|_| Failure::Storage)?;
        let client = transport::client().map_err(|_| Failure::Offline)?;
        for artifact in &FILES {
            let mut response = client
                .get(format!("{BASE}/{REVISION}/models/{}.gz", artifact.name))
                .timeout(Duration::from_secs(300))
                .send()
                .await
                .map_err(|error| {
                    if error.is_connect() {
                        Failure::Offline
                    } else {
                        Failure::Download
                    }
                })?
                .error_for_status()
                .map_err(|_| Failure::Download)?;
            let mut output = File::create_new(staging.join(format!("{}.gz", artifact.name)))
                .map_err(|_| Failure::Storage)?;
            let mut length = 0;
            let mut hash = Sha256::new();
            while let Some(chunk) = response.chunk().await.map_err(|_| Failure::Download)? {
                length += chunk.len() as u64;
                if length > artifact.download {
                    return Err(Failure::Corrupt);
                }
                output.write_all(&chunk).map_err(|_| Failure::Storage)?;
                hash.update(&chunk);
                self.lock().map_err(|_| Failure::Storage)?.downloaded += chunk.len() as u64;
            }
            if length != artifact.download || digest(hash)? != artifact.sha {
                return Err(Failure::Corrupt);
            }
        }
        self.lock().map_err(|_| Failure::Storage)?.preparing = true;
        Ok(())
    }

    pub(super) fn prepare(&self, stop: &AtomicBool) -> InstallResult<()> {
        let staging = self.root.join(STAGING);
        for artifact in &FILES {
            unpack(&staging, artifact, stop)?;
        }
        if stop.load(Ordering::Acquire) {
            return Err(Failure::Interrupted);
        }
        Engine::load(&staging)?;
        sync_directory(&staging);
        Ok(())
    }

    pub(super) fn finish(
        &self,
        installer: &Installer,
        mut result: InstallResult<()>,
    ) -> Result<bool> {
        let mut state = self.lock()?;
        let cancelled = installer.stop.load(Ordering::Acquire);
        if cancelled {
            result = Err(Failure::Interrupted);
        }
        if result.is_ok() {
            let staging = self.root.join(STAGING);
            result = self.cleanup(PACK).and_then(|_| {
                fs::rename(staging, self.root.join(PACK)).map_err(|_| Failure::Storage)
            });
            sync_directory(&self.root);
        }
        if result.is_err() && self.cleanup(STAGING).is_err() {
            result = Err(Failure::Storage);
        }
        state.install = None;
        state.error = match result {
            Err(Failure::Interrupted) if cancelled => None,
            other => other.err(),
        };
        state.preparing = false;
        state.downloaded = 0;
        state.verified = None;
        Ok(result.is_ok())
    }

    pub(super) async fn acquire(&self) -> Result<OwnedSemaphorePermit> {
        self.gate
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| Error::Busy)
    }

    pub(super) fn load(&self) -> Result<Engine> {
        let path = self.root.join(PACK);
        let loaded = media::directory(&self.root)
            .map_err(|_| Failure::Corrupt)
            .and_then(|()| Engine::load(&path));
        loaded.map_err(|error| {
            if let Ok(mut state) = self.lock() {
                state.error = Some(error);
                state.verified = None;
            }
            Error::ModelUnavailable
        })
    }
}

impl Installer {
    pub(super) fn token(&self) -> Arc<AtomicBool> {
        self.stop.clone()
    }
}

fn digest(hash: Sha256) -> InstallResult<String> {
    media::digest_hex(hash).map_err(|_| Failure::Storage)
}

fn timestamps(path: &Path) -> InstallResult<[SystemTime; 3]> {
    let mut stamps = [SystemTime::UNIX_EPOCH; 3];
    for (f, stamp) in FILES.iter().zip(&mut stamps) {
        let metadata = media::checked_metadata(&path.join(f.name)).map_err(|_| Failure::Corrupt)?;
        if !metadata.is_file() || metadata.len() != f.size {
            return Err(Failure::Corrupt);
        }
        *stamp = metadata.modified().map_err(|_| Failure::Storage)?;
    }
    Ok(stamps)
}

fn unpack(staging: &Path, artifact: &Artifact, stop: &AtomicBool) -> InstallResult<()> {
    let archive = staging.join(format!("{}.gz", artifact.name));
    let file = media::regular_file(&archive).map_err(|_| Failure::Storage)?;
    let mut decoder = GzDecoder::new(BufReader::new(file));
    let mut output = File::create_new(staging.join(artifact.name)).map_err(|_| Failure::Storage)?;
    let mut hash = Sha256::new();
    let mut length = 0;
    let mut buffer = [0; 65536];
    loop {
        if stop.load(Ordering::Acquire) {
            return Err(Failure::Interrupted);
        }
        let n = decoder.read(&mut buffer).map_err(|_| Failure::Corrupt)?;
        if n == 0 {
            break;
        }
        length += n as u64;
        if length > artifact.size {
            return Err(Failure::Corrupt);
        }
        hash.update(&buffer[..n]);
        output
            .write_all(&buffer[..n])
            .map_err(|_| Failure::Storage)?;
    }
    if length != artifact.size || digest(hash)? != artifact.unpacked_sha {
        return Err(Failure::Corrupt);
    }
    output.sync_all().map_err(|_| Failure::Storage)?;
    drop(decoder);
    fs::remove_file(archive).map_err(|_| Failure::Storage)
}

pub(super) fn sync_directory(path: &Path) {
    #[cfg(unix)]
    if let Ok(file) = File::open(path) {
        let _ = file.sync_all();
    }
    #[cfg(not(unix))]
    let _ = path;
}

fn model_bytes(path: &Path, artifact: &Artifact) -> InstallResult<Vec<u8>> {
    let file = media::regular_file(&path.join(artifact.name)).map_err(|_| Failure::Corrupt)?;
    let mut bytes = Vec::with_capacity(artifact.size as usize);
    file.take(artifact.size + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Failure::Storage)?;
    if bytes.len() as u64 != artifact.size {
        return Err(Failure::Corrupt);
    }
    let mut hash = Sha256::new();
    hash.update(&bytes);
    if digest(hash)? != artifact.unpacked_sha {
        return Err(Failure::Corrupt);
    }
    Ok(bytes)
}

pub(super) struct Engine {
    models: tinyasr::Models,
    lid: tinyasr::lid::Model,
}

impl Engine {
    fn load(path: &Path) -> InstallResult<Self> {
        media::directory(path).map_err(|_| Failure::Corrupt)?;
        if tinyasr::version() < REQUIRED_API {
            return Err(Failure::Corrupt);
        }
        let vad = model_bytes(path, &FILES[1])?;
        let mut models = tinyasr::Models::load(tinyasr::Files {
            asr: &model_bytes(path, &FILES[0])?,
            vad: &vad,
        })
        .map_err(|_| Failure::Corrupt)?;
        let mut lid = tinyasr::lid::Model::from_bytes(&model_bytes(path, &FILES[2])?)
            .map_err(|_| Failure::Corrupt)?;
        lid.set_vad(&vad).map_err(|_| Failure::Corrupt)?;
        if !["en", "ru", "uk"]
            .iter()
            .all(|code| models.langs().contains(code))
            || !["en", "ru"]
                .iter()
                .all(|code| lid.languages().iter().any(|item| item == code))
        {
            return Err(Failure::Corrupt);
        }
        let threads = std::thread::available_parallelism().map_or(1, |n| n.get().min(2));
        models.set_threads(threads);
        lid.set_threads(threads);
        Ok(Self { models, lid })
    }

    pub(super) fn transcribe(
        &self,
        wav: &[u8],
        language: Language,
        auto_language: &Mutex<Option<Language>>,
        checked: impl Fn() -> Result<()>,
    ) -> Result<String> {
        let pcm = pcm(wav)?;
        checked()?;
        let ranges = self
            .lid
            .speech_ranges(&pcm)
            .ok_or(Error::ModelUnavailable)?;
        if ranges.is_empty() {
            return Ok(String::new());
        }
        checked()?;
        let lang = match language.code() {
            Some(code) => code,
            None => {
                let mut speech = Vec::new();
                let limit = tinyasr::SAMPLE_RATE as usize * 30;
                for (start, end) in ranges {
                    speech.extend_from_slice(&pcm[start..end.min(start + limit - speech.len())]);
                    if speech.len() == limit {
                        break;
                    }
                }
                let candidate = self.guess(&speech)?;
                checked()?;
                let mut confident = auto_language.lock().map_err(|_| Error::Storage)?;
                detected_language(&mut confident, candidate, speech.len())
                    .code()
                    .ok_or(Error::ModelUnavailable)?
            }
        };
        checked()?;
        let mut session = tinyasr::Transcription::new(&self.models, lang, 4)
            .map_err(|_| Error::ModelUnavailable)?;
        let mut text = String::new();
        let mut units = 0;
        let mut chunks = pcm.chunks(tinyasr::SAMPLE_RATE as usize * 2).peekable();
        while let Some(chunk) = chunks.next() {
            checked()?;
            session.push(chunk);
            if chunks.peek().is_none() {
                session.finish();
            }
            for piece in session.by_ref() {
                checked()?;
                for word in piece {
                    if !word.join && !text.is_empty() {
                        text.push(' ');
                        units += 1;
                    }
                    units += word.text.encode_utf16().count();
                    if units > 32_000 {
                        return Err(Error::OutputLimit);
                    }
                    text.push_str(&word.text);
                }
            }
        }
        checked()?;
        Ok(text.split_whitespace().collect::<Vec<_>>().join(" "))
    }

    fn guess(&self, audio: &[f32]) -> Result<(Language, f32)> {
        let candidates = [("en", Language::En), ("ru", Language::Ru)];
        let probabilities = self.lid.predict_parallel(audio, tinyasr::lid::Mode::Fast);
        let restricted = self.lid.restrict(&probabilities, &["en", "ru"]);
        candidates
            .into_iter()
            .filter_map(|(code, lang)| {
                let index = self
                    .lid
                    .languages()
                    .iter()
                    .position(|label| label == code)?;
                restricted.get(index).map(|p| (lang, *p))
            })
            .max_by(|a, b| a.1.total_cmp(&b.1))
            .ok_or(Error::ModelUnavailable)
    }
}

fn detected_language(
    confident: &mut Option<Language>,
    (guess, probability): (Language, f32),
    speech_samples: usize,
) -> Language {
    let rate = tinyasr::SAMPLE_RATE as usize;
    let threshold = match speech_samples / rate {
        0 | 1 => 0.85,
        2..=4 => 0.75,
        _ => 0.60,
    };
    if probability >= threshold {
        *confident = Some(guess);
    }
    if probability >= 0.4 {
        guess
    } else {
        confident.unwrap_or(Language::En)
    }
}

fn pcm(wav: &[u8]) -> Result<Vec<f32>> {
    let header = wav.get(..44).ok_or(Error::Media)?;
    let samples = &wav[44..];
    if &header[0..4] != b"RIFF"
        || &header[8..40] != b"WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data"
        || u32::from_le_bytes(header[4..8].try_into().unwrap()) as usize != wav.len() - 8
        || u32::from_le_bytes(header[40..44].try_into().unwrap()) as usize != samples.len()
        || samples.is_empty()
        || !samples.len().is_multiple_of(2)
        || samples.len() > MAX_SAMPLES * 2
    {
        return Err(Error::Media);
    }
    Ok(samples
        .as_chunks::<2>()
        .0
        .iter()
        .map(|&sample| f32::from(i16::from_le_bytes(sample)) / 32768.0)
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_pcm_only() {
        let mut wav = super::super::decode::wav(&[i16::MIN, 0, 16384]);
        assert_eq!(pcm(&wav), Ok(vec![-1.0, 0.0, 0.5]));
        wav[24] ^= 1;
        assert_eq!(pcm(&wav), Err(Error::Media));
        assert_eq!(pcm(&[]), Err(Error::Media));
    }

    #[test]
    fn weak_language_guess_does_not_replace_a_confident_language() {
        let mut confident = None;
        let rate = tinyasr::SAMPLE_RATE as usize;
        assert!(detected_language(&mut confident, (Language::Ru, 0.38), rate) == Language::En);
        assert!(detected_language(&mut confident, (Language::Ru, 0.61), 5 * rate) == Language::Ru);
        assert!(detected_language(&mut confident, (Language::En, 0.54), rate) == Language::En);
        assert!(detected_language(&mut confident, (Language::En, 0.35), rate) == Language::Ru);
    }

    #[test]
    fn unfinished_staging_and_incomplete_model_do_not_count_as_installed() {
        let root = tempfile::tempdir().unwrap();
        fs::create_dir(root.path().join(STAGING)).unwrap();
        let model = LocalModel::new(root.path().to_owned());
        let interrupted = model.snapshot().unwrap();
        assert_eq!(interrupted.error, Some(Failure::Interrupted));
        assert!(!root.path().join(STAGING).exists());
        fs::create_dir(root.path().join(PACK)).unwrap();
        assert_eq!(model.snapshot().unwrap().error, Some(Failure::Corrupt));
        model.remove().unwrap();
        assert!(matches!(model.snapshot().unwrap().status, Phase::Absent));
    }

    #[test]
    fn abort_removes_staging_and_blocks_conflicting_actions() {
        let root = tempfile::tempdir().unwrap();
        let model = LocalModel::new(root.path().to_owned());
        let installer = model.start().unwrap().unwrap();
        fs::create_dir(root.path().join(STAGING)).unwrap();
        assert!(matches!(model.start(), Err(Error::Busy)));
        assert_eq!(model.remove(), Err(Error::Busy));
        model.cancel().unwrap();
        assert!(!model.finish(&installer, Ok(())).unwrap());
        drop(installer);
        assert!(matches!(model.snapshot().unwrap().status, Phase::Absent));
        assert!(!root.path().join(STAGING).exists());
    }

    #[test]
    #[ignore = "requires pinned archives and synthetic PCM from the desktop TinyASR fixture set"]
    fn prepares_and_recognizes_with_the_real_pinned_pack() {
        let fixtures = PathBuf::from(std::env::var_os("PLUMB_TINYASR_FIXTURES").unwrap());
        let root = tempfile::tempdir().unwrap();
        let model = LocalModel::new(root.path().to_owned());
        let installer = model.start().unwrap().unwrap();
        let staging = root.path().join(STAGING);
        fs::create_dir(&staging).unwrap();
        for artifact in &FILES {
            let stem = format!("{}.gz", artifact.name);
            let source = if artifact.name == "silero_vad.onnx" {
                stem.clone()
            } else {
                format!("github-{stem}")
            };
            fs::copy(fixtures.join("upstream").join(source), staging.join(stem)).unwrap();
        }
        model.prepare(&installer.token()).unwrap();
        assert!(model.finish(&installer, Ok(())).unwrap());
        drop(installer);
        let restarted = LocalModel::new(root.path().into());
        assert!(matches!(
            restarted.snapshot().unwrap().status,
            Phase::Installed
        ));
        let engine = restarted.load().unwrap();
        let wav = |name| {
            let bytes = fs::read(fixtures.join(name)).unwrap();
            let samples: Vec<_> = bytes
                .as_chunks::<2>()
                .0
                .iter()
                .map(|&s| i16::from_le_bytes(s))
                .collect();
            super::super::decode::wav(&samples)
        };
        for (file, language, snippet) in [
            ("ru1.pcm", Language::Auto, "открыли окно"),
            ("en2.pcm", Language::Auto, "near the park"),
            ("ru4.pcm", Language::Ru, "Добрый день"),
            ("en4.pcm", Language::En, "Good morning"),
        ] {
            let actual = engine
                .transcribe(&wav(file), language, &Mutex::new(None), || Ok(()))
                .unwrap();
            assert!(actual.contains(snippet), "{file}: {actual}");
        }
        for language in [Language::Auto, Language::Ru, Language::En, Language::Uk] {
            let silent = engine
                .transcribe(&wav("silence1.pcm"), language, &Mutex::new(None), || Ok(()))
                .unwrap();
            assert!(silent.is_empty());
        }
        assert_eq!(
            engine.transcribe(&wav("ru1.pcm"), Language::Auto, &Mutex::new(None), || Err(
                Error::Cancelled
            )),
            Err(Error::Cancelled)
        );
        drop(engine);
        File::options()
            .write(true)
            .open(root.path().join(PACK).join(FILES[0].name))
            .unwrap()
            .set_len(10)
            .unwrap();
        assert_eq!(restarted.snapshot().unwrap().error, Some(Failure::Corrupt));
        assert!(matches!(restarted.load(), Err(Error::ModelUnavailable)));
        restarted.remove().unwrap();
        assert!(matches!(
            restarted.snapshot().unwrap().status,
            Phase::Absent
        ));
    }
}
