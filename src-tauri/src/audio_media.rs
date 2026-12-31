//! Local media decoding through the bundled, restricted FFmpeg tools.
use crate::model::{Error, Result};
use serde::Deserialize;
use std::{
    fs::File,
    io::{Read, Seek, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::mpsc::{sync_channel, RecvTimeoutError},
    time::{Duration, Instant},
};

pub(crate) const MAX_INPUT: u64 = 1 << 30;
const MAX_MASTER: u64 = 120 << 20;
const MAX_SECONDS: u64 = 3 * 60 * 60;
const RECORDING_MAX_SECONDS: u64 = MAX_SECONDS + 1;
pub(crate) const DICTATION_SECONDS: u64 = 10 * 60;
const MASTER_END_MS: u64 = MAX_SECONDS * 1000 - 50;
const FORMATS: &str = "aac,avi,flac,matroska,webm,mov,mp3,ogg,wav";
const BUFFER: usize = 64 * 1024;
const MAX_STREAMS: usize = 64;
const MAX_CHANNELS: u32 = 32;
const MAX_RATE: u32 = 384_000;

#[derive(Deserialize)]
struct Probe {
    format: Format,
    streams: Vec<Track>,
}

#[derive(Deserialize)]
struct Format {
    format_name: String,
}

#[derive(Deserialize)]
pub(crate) struct Track {
    index: u32,
    codec_type: String,
    codec_name: Option<String>,
    sample_rate: Option<String>,
    channels: Option<u32>,
    #[serde(default)]
    disposition: Disposition,
    profile: Option<String>,
    duration: Option<String>,
}

#[derive(Default, Deserialize)]
struct Disposition {
    default: u8,
    attached_pic: u8,
}

pub(crate) struct Media {
    pub(crate) has_video: bool,
    pub(crate) track: Option<Track>,
}

// Match tauri-build's externalBin destination. Cargo can run unit tests
// from either deps/ or build/<package>/<hash>/out/ in the same profile.
#[cfg(test)]
fn test_profile(out: &Path) -> Result<&Path> {
    out.ancestors()
        .find(|path| path.ends_with("build"))
        .and_then(Path::parent)
        .ok_or(Error::File)
}

fn executable(name: &str) -> Result<PathBuf> {
    let name = format!("plumb-{name}{}", std::env::consts::EXE_SUFFIX);
    #[cfg(test)]
    {
        if let Some(dir) = std::env::var_os("PLUMB_TEST_MEDIA_BIN") {
            return Ok(PathBuf::from(dir).join(name).canonicalize()?);
        }
        Ok(test_profile(Path::new(env!("OUT_DIR")))?.join(name))
    }
    #[cfg(not(test))]
    {
        let exe = std::env::current_exe()?;
        Ok(exe.parent().ok_or(Error::File)?.join(name))
    }
}

struct Process(Child);

impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn command(name: &str, input: &mut File) -> Result<Command> {
    input.rewind()?;
    let exe = executable(name)?;
    let mut cmd = Command::new(&exe);
    cmd.current_dir(exe.parent().ok_or(Error::File)?)
        .env_clear()
        .stdin(input.try_clone()?)
        .stderr(Stdio::null())
        .stdout(Stdio::piped())
        .args(["-v", "error", "-max_alloc", "33554432", "-threads", "1"])
        .args(["-protocol_whitelist", "fd", "-format_whitelist", FORMATS])
        // Bound demuxer probing, even when timestamps or indexes lie.
        .args([
            "-max_streams",
            &MAX_STREAMS.to_string(),
            "-probesize",
            "5000000",
            "-analyzeduration",
            "5000000",
        ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    Ok(cmd)
}

// Only one chunk can queue between the reader and the consumer. Polling while
// the pipe is idle keeps cancellation and deadlines effective during probing.
fn read_process(
    cmd: &mut Command,
    check: &mut impl FnMut() -> Result<()>,
    mut consume: impl FnMut(&[u8]) -> Result<()>,
) -> Result<()> {
    check()?;
    let mut child = Process(cmd.spawn()?);
    let mut pipe = child.0.stdout.take().ok_or(Error::File)?;
    let (tx, rx) = sync_channel(1);
    let reader = std::thread::Builder::new().spawn(move || -> std::io::Result<()> {
        loop {
            let mut chunk = vec![0; BUFFER];
            let n = pipe.read(&mut chunk)?;
            if n == 0 {
                return Ok(());
            }
            chunk.truncate(n);
            if tx.send(chunk).is_err() {
                return Ok(());
            }
        }
    })?;
    let result = (|| {
        loop {
            check()?;
            match rx.recv_timeout(Duration::from_millis(25)) {
                Ok(chunk) => consume(&chunk)?,
                Err(RecvTimeoutError::Timeout) => continue,
                Err(RecvTimeoutError::Disconnected) => break,
            }
        }
        wait(&mut child, check)
    })();
    drop(rx);
    drop(child);
    reader.join().map_err(|_| Error::File)??;
    result
}

fn wait(child: &mut Process, check: &mut impl FnMut() -> Result<()>) -> Result<()> {
    loop {
        check()?;
        if let Some(status) = child.0.try_wait()? {
            return if status.success() {
                Ok(())
            } else {
                Err(Error::AudioInvalid)
            };
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

fn expected(ext: &str) -> Option<&'static str> {
    Some(match ext {
        "m4a" | "mp4" | "mov" => "mov",
        "webm" | "mkv" => "matroska",
        "avi" => "avi",
        "mp3" => "mp3",
        "aac" => "aac",
        "ogg" | "oga" | "opus" => "ogg",
        "wav" => "wav",
        "flac" => "flac",
        _ => return None,
    })
}

pub(crate) fn supported_codec(codec: &str) -> bool {
    if matches!(
        codec,
        "mp3" | "aac" | "opus" | "vorbis" | "flac" | "alac" | "ac3" | "eac3"
    ) {
        return true;
    }
    let Some(pcm) = codec.strip_prefix("pcm_") else {
        return false;
    };
    if matches!(pcm, "alaw" | "mulaw") {
        return true;
    }
    let Some(size) = pcm.strip_prefix(['s', 'u', 'f']) else {
        return false;
    };
    matches!(
        size.strip_suffix("le")
            .or_else(|| size.strip_suffix("be"))
            .unwrap_or(size),
        "8" | "16" | "24" | "32" | "64"
    )
}

impl Track {
    fn rate(&self) -> Result<u32> {
        let rate = self
            .sample_rate
            .as_deref()
            .and_then(|rate| rate.parse::<u32>().ok());
        match (rate, self.channels) {
            (Some(rate @ 1..=MAX_RATE), Some(1..=MAX_CHANNELS)) => Ok(rate),
            _ => Err(Error::AudioUnsupported),
        }
    }
}

pub(crate) fn probe(
    file: &mut File,
    ext: &str,
    check: &mut impl FnMut() -> Result<()>,
) -> Result<Media> {
    let len = file.metadata()?.len();
    if len == 0 {
        return Err(Error::AudioInvalid);
    }
    if len > MAX_INPUT {
        return Err(Error::TooLarge);
    }
    let expected = expected(ext).ok_or(Error::AudioUnsupported)?;
    let mut cmd = command("ffprobe", file)?;
    cmd.args([
        "-show_entries",
        "format=format_name:stream=index,codec_type,codec_name,profile,sample_rate,channels,duration:stream_disposition=default,attached_pic",
        "-of", "json", "-i", "fd:",
    ]);
    let mut response = Vec::new();
    read_process(&mut cmd, check, |chunk| {
        if response.len() + chunk.len() > BUFFER {
            return Err(Error::AudioInvalid);
        }
        response.extend_from_slice(chunk);
        Ok(())
    })?;
    parse_probe(&response, ext, expected)
}

fn parse_probe(response: &[u8], ext: &str, expected: &str) -> Result<Media> {
    let probe: Probe = serde_json::from_slice(response).map_err(|_| Error::AudioInvalid)?;
    if !probe
        .format
        .format_name
        .split(',')
        .any(|name| name == expected)
        || probe.streams.is_empty()
        || probe.streams.len() > MAX_STREAMS
        || probe.streams.iter().any(|stream| {
            stream
                .channels
                .is_some_and(|n| !(1..=MAX_CHANNELS).contains(&n))
        })
    {
        return Err(Error::AudioInvalid);
    }
    let has_video = probe
        .streams
        .iter()
        .any(|s| s.codec_type == "video" && s.disposition.attached_pic == 0);
    if has_video && !matches!(ext, "mov" | "mp4" | "webm" | "mkv" | "avi") {
        return Err(Error::AudioUnsupported);
    }
    let mut audio = probe
        .streams
        .into_iter()
        .filter(|s| s.codec_type == "audio")
        .peekable();
    if audio.peek().is_none() {
        return if has_video {
            Ok(Media {
                has_video,
                track: None,
            })
        } else {
            Err(Error::AudioUnsupported)
        };
    }
    let mut supported = audio.filter(|s| s.codec_name.as_deref().is_some_and(supported_codec));
    let first = supported.next().ok_or(Error::AudioUnsupported)?;
    let track = if first.disposition.default == 1 {
        first
    } else {
        supported
            .find(|s| s.disposition.default == 1)
            .unwrap_or(first)
    };
    track.rate()?;
    Ok(Media {
        has_video,
        track: Some(track),
    })
}

#[derive(Clone, Copy)]
pub(crate) enum RecordingOutput {
    Attachment,
    Download,
}

fn limit_to_master(cmd: &mut Command) {
    // The filter rebuilds the timeline from decoded samples. Leave room for
    // AAC priming and final packet padding in the encoded master.
    cmd.args(["-t", &format!("{MASTER_END_MS}ms")]);
}

fn within_aac_padding(track: &Track, rate: u32, samples: u64, limit: u64) -> bool {
    if track.codec_name.as_deref() != Some("aac") || track.profile.as_deref() != Some("LC") {
        return false;
    }
    let decoded = samples as f64 / f64::from(rate);
    let Some(duration) = track
        .duration
        .as_deref()
        .and_then(|value| value.parse::<f64>().ok())
    else {
        return false;
    };
    // Match KakDela's comparison in seconds, including the operation order
    // at the final AAC-LC packet boundary.
    duration.is_finite()
        && duration > 0.
        && duration <= decoded
        && decoded - duration <= 1024. / f64::from(rate) + 0.001
        && duration <= limit as f64
}

fn decode_command(input: &mut File, track: &Track, interrupted: bool) -> Result<Command> {
    let mut cmd = command("ffmpeg", input)?;
    cmd.args(["-nostdin", "-filter_threads", "1"]);
    if interrupted {
        // A recorder timeslice can end inside the last packet. Keep complete
        // packets and let the demuxer discard packets flagged as corrupt.
        cmd.args(["-fflags", "+discardcorrupt"]);
    } else {
        cmd.args(["-xerror", "-err_detect", "explode"]);
    }
    cmd.args(["-threads", "1", "-i", "fd:", "-map"])
        .arg(format!("0:{}", track.index))
        .args([
            "-vn",
            "-sn",
            "-dn",
            "-map_metadata",
            "-1",
            "-map_metadata:s:a",
            "-1",
            "-map_chapters",
            "-1",
        ])
        .args(["-af", "asetpts=N/SR/TB", "-ac", "1", "-threads", "1"]);
    Ok(cmd)
}

/// Count emitted PCM, including the final packet, independently of timestamps.
pub(crate) fn pcm(
    input: &mut File,
    track: &Track,
    at_rate: Option<u32>,
    check: &mut impl FnMut() -> Result<()>,
    consume: impl FnMut(&[u8]) -> Result<()>,
) -> Result<u64> {
    decode_pcm(input, track, at_rate, check, consume, DecodePolicy::Strict)
}

#[derive(Clone, Copy)]
enum DecodePolicy {
    Strict,
    MovImport,
    Recording(RecordingOutput),
    Dictation,
}

impl DecodePolicy {
    fn within_limit(self, track: &Track, rate: u32, bytes: u64) -> bool {
        let seconds = match self {
            Self::Recording(RecordingOutput::Attachment) => RECORDING_MAX_SECONDS,
            Self::Dictation => DICTATION_SECONDS + 1,
            _ => MAX_SECONDS,
        };
        if bytes <= seconds * u64::from(rate) * 2 {
            return true;
        }
        // Only these inputs have passed the MOV-family container check.
        // A recorder attachment can otherwise only contain WebM or Ogg.
        matches!(
            self,
            Self::MovImport | Self::Recording(RecordingOutput::Attachment)
        ) && within_aac_padding(track, rate, bytes.div_ceil(2), seconds)
    }
}

fn decode_pcm(
    input: &mut File,
    track: &Track,
    at_rate: Option<u32>,
    check: &mut impl FnMut() -> Result<()>,
    mut consume: impl FnMut(&[u8]) -> Result<()>,
    policy: DecodePolicy,
) -> Result<u64> {
    let rate = at_rate.unwrap_or(track.rate()?);
    let mut cmd = decode_command(input, track, matches!(policy, DecodePolicy::Recording(_)))?;
    if matches!(policy, DecodePolicy::Recording(RecordingOutput::Download)) {
        limit_to_master(&mut cmd);
    }
    cmd.args([
        "-ar",
        &rate.to_string(),
        "-c:a",
        "pcm_s16le",
        "-f",
        "s16le",
        "pipe:1",
    ]);
    let mut bytes = 0u64;
    read_process(&mut cmd, check, |chunk| {
        bytes += chunk.len() as u64;
        if !policy.within_limit(track, rate, bytes) {
            return Err(Error::TooLarge);
        }
        consume(chunk)
    })?;
    if bytes == 0 || !bytes.is_multiple_of(2) {
        return Err(Error::AudioInvalid);
    }
    Ok(bytes / 2)
}

pub(crate) fn normalize(
    mut source: File,
    ext: &str,
    root: &Path,
    output: File,
    active: impl Fn() -> bool,
) -> Result<File> {
    let deadline = Instant::now() + Duration::from_secs(1200);
    let mut check = || {
        if !active() {
            Err(Error::AudioCancelled)
        } else if Instant::now() >= deadline {
            Err(Error::AudioTimeout)
        } else {
            Ok(())
        }
    };
    // Freeze the selection for the independent decode and encode passes. The
    // renderer receives neither a source path nor handles to these files.
    check()?;
    expected(ext).ok_or(Error::AudioUnsupported)?;
    let size = source.metadata()?.len();
    if size > MAX_INPUT {
        return Err(Error::TooLarge);
    }
    let mut input = tempfile::tempfile_in(root)?;
    let mut buffer = vec![0; BUFFER];
    let mut copied = 0;
    loop {
        check()?;
        let n = source.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        copied += n as u64;
        if copied > MAX_INPUT {
            return Err(Error::TooLarge);
        }
        input.write_all(&buffer[..n])?;
    }
    if copied != size {
        return Err(Error::AudioInvalid);
    }
    normalize_frozen(input, ext, output, &mut check, None)
}

pub(crate) fn recover_recording(
    input: File,
    ext: &str,
    output: File,
    purpose: RecordingOutput,
) -> Result<File> {
    let deadline = Instant::now() + Duration::from_secs(1200);
    normalize_frozen(
        input,
        ext,
        output,
        &mut || {
            if Instant::now() >= deadline {
                Err(Error::AudioTimeout)
            } else {
                Ok(())
            }
        },
        Some(purpose),
    )
}

fn normalize_frozen(
    mut input: File,
    ext: &str,
    mut output: File,
    check: &mut impl FnMut() -> Result<()>,
    recording: Option<RecordingOutput>,
) -> Result<File> {
    let interrupted = recording.is_some();
    let media = probe(&mut input, ext, check).map_err(|error| match error {
        Error::AudioUnsupported if interrupted => Error::AudioInvalid,
        error => error,
    })?;
    if interrupted && media.has_video {
        return Err(Error::AudioInvalid);
    }
    let track = media.track.ok_or(if interrupted {
        Error::AudioInvalid
    } else {
        Error::AudioNoTrack
    })?;
    if interrupted
        && !matches!(
            (ext, track.codec_name.as_deref()),
            ("webm" | "ogg", Some("opus" | "vorbis")) | ("m4a", Some("aac"))
        )
    {
        return Err(Error::AudioInvalid);
    }
    let policy = match (recording, expected(ext)) {
        (Some(purpose), _) => DecodePolicy::Recording(purpose),
        (None, Some("mov")) => DecodePolicy::MovImport,
        _ => DecodePolicy::Strict,
    };
    let samples = decode_pcm(&mut input, &track, None, check, |_| Ok(()), policy)?;
    let duration = samples as f64 / f64::from(track.rate()?);
    let master_end = MASTER_END_MS as f64 / 1000.;
    let mut cmd = decode_command(&mut input, &track, interrupted)?;
    // An audio-only conventional MP4 is seekable even for long recordings.
    // Reserve room for AAC priming and final packet padding at the limit,
    // including for the legacy decoder used by portable ZIP validation.
    if interrupted || duration >= master_end {
        limit_to_master(&mut cmd);
    }
    cmd.args([
        "-ar",
        "44100",
        "-c:a",
        "aac",
        "-profile:a",
        "aac_low",
        "-b:a",
        "64k",
        "-fs",
        &(MAX_MASTER + 1).to_string(),
        "-f",
        "ipod",
        "fd:",
    ])
    .stdout(output.try_clone()?);
    check()?;
    let mut child = Process(cmd.spawn()?);
    wait(&mut child, check).map_err(|error| match error {
        // The source passed the same decode above. A failed master write
        // remains retryable, including a full destination volume.
        Error::AudioInvalid if interrupted => Error::File,
        error => error,
    })?;
    if output.metadata()?.len() > MAX_MASTER {
        return Err(Error::TooLarge);
    }
    let master = probe(&mut output, "m4a", check)?
        .track
        .ok_or(Error::AudioInvalid)?;
    let reported = master
        .duration
        .as_deref()
        .and_then(|s| s.parse::<f64>().ok());
    if master.codec_name.as_deref() != Some("aac")
        || master.profile.as_deref() != Some("LC")
        || master.channels != Some(1)
        || !reported.is_some_and(|s| s > 0. && s <= MAX_SECONDS as f64)
    {
        return Err(Error::AudioInvalid);
    }
    let retained =
        pcm(&mut output, &master, None, check, |_| Ok(()))? as f64 / f64::from(master.rate()?);
    let expected = if interrupted {
        duration.min(master_end)
    } else {
        duration
    };
    if (retained - expected).abs() > 0.15 {
        return Err(Error::AudioInvalid);
    }
    output.rewind()?;
    Ok(output)
}

pub(crate) const DECODER: &str = "ffmpeg-8.1.4";

fn capture_track(
    input: &mut File,
    ext: &str,
    check: &mut impl FnMut() -> Result<()>,
) -> Result<Track> {
    let media = probe(input, ext, check)?;
    let track = media.track.ok_or(Error::AudioInvalid)?;
    if media.has_video
        || !matches!(
            (ext, track.codec_name.as_deref()),
            ("webm" | "ogg", Some("opus")) | ("m4a", Some("aac"))
        )
    {
        return Err(Error::AudioUnsupported);
    }
    Ok(track)
}

/// Decode a fresh microphone request. Container detection uses the captured
/// bytes because the speech IPC accepts a raw body and no filename.
pub(crate) fn speech_pcm(
    input: &mut File,
    check: &mut impl FnMut() -> Result<()>,
    consume: impl FnMut(&[u8]) -> Result<()>,
) -> Result<u64> {
    check()?;
    input.rewind()?;
    let mut header = [0; 8];
    input
        .read_exact(&mut header)
        .map_err(|_| Error::AudioInvalid)?;
    let ext = if header.starts_with(b"\x1a\x45\xdf\xa3") {
        "webm"
    } else if header.starts_with(b"OggS") {
        "ogg"
    } else if &header[4..] == b"ftyp" {
        "m4a"
    } else {
        return Err(Error::AudioUnsupported);
    };
    let track = capture_track(input, ext, check)?;
    decode_pcm(
        input,
        &track,
        Some(16000),
        check,
        consume,
        DecodePolicy::Dictation,
    )
}

pub(crate) enum ChatDecodeError<E> {
    Media(Error),
    Consumer(E),
}

pub(crate) fn chat_pcm<E>(
    input: &mut File,
    ext: &str,
    mut check: impl FnMut() -> Result<()>,
    emit: impl FnMut(Vec<u8>) -> std::result::Result<(), E>,
) -> std::result::Result<bool, ChatDecodeError<E>> {
    let Some(track) = probe(input, ext, &mut check)
        .map_err(ChatDecodeError::Media)?
        .track
    else {
        return Ok(false);
    };
    wav_parts(input, &track, check, emit)?;
    Ok(true)
}

pub(crate) fn note_webm_pcm<E>(
    input: &mut File,
    mut check: impl FnMut() -> Result<()>,
    emit: impl FnMut(Vec<u8>) -> std::result::Result<(), E>,
) -> std::result::Result<(), ChatDecodeError<E>> {
    let track = capture_track(input, "webm", &mut check).map_err(ChatDecodeError::Media)?;
    wav_parts(input, &track, check, emit)
}

fn wav_parts<E>(
    input: &mut File,
    track: &Track,
    mut check: impl FnMut() -> Result<()>,
    mut emit: impl FnMut(Vec<u8>) -> std::result::Result<(), E>,
) -> std::result::Result<(), ChatDecodeError<E>> {
    const RATE: u32 = 16000;
    const MINUTE: usize = RATE as usize * 60 * 2;
    let mut part = Vec::with_capacity(MINUTE);
    let mut consumer = None;
    let decoded = pcm(input, track, Some(RATE), &mut check, |mut chunk| {
        while !chunk.is_empty() {
            let count = chunk.len().min(MINUTE - part.len());
            part.extend_from_slice(&chunk[..count]);
            chunk = &chunk[count..];
            if part.len() == MINUTE {
                if let Err(error) = emit(wav_part(&part)) {
                    consumer = Some(error);
                    return Err(Error::AudioCancelled);
                }
                part.clear();
            }
        }
        Ok(())
    });
    if let Some(error) = consumer {
        return Err(ChatDecodeError::Consumer(error));
    }
    decoded.map_err(ChatDecodeError::Media)?;
    if !part.is_empty() {
        emit(wav_part(&part)).map_err(ChatDecodeError::Consumer)?;
    }
    Ok(())
}

fn wav_part(pcm: &[u8]) -> Vec<u8> {
    let size = pcm.len() as u32;
    let mut output = Vec::with_capacity(44 + pcm.len());
    output.extend(b"RIFF");
    output.extend((36 + size).to_le_bytes());
    output.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0\x80\x3e\0\0\0\x7d\0\0\x02\0\x10\0data");
    output.extend(size.to_le_bytes());
    output.extend(pcm);
    output
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn test_decoder_uses_the_cargo_profile_for_both_build_layouts() {
        let profile = Path::new("build/target/debug");
        for relative in ["build/plumb-hash/out", "build/plumb/hash/out"] {
            assert_eq!(test_profile(&profile.join(relative)).unwrap(), profile);
        }
        assert!(test_profile(Path::new("target/debug/deps")).is_err());
    }

    #[test]
    fn bundled_media_executables_start() {
        for name in ["ffprobe", "ffmpeg"] {
            let path = executable(name).unwrap();
            assert!(path.is_file(), "Missing bundled {name} in the test profile");
            let result = Command::new(path)
                .env_clear()
                .arg("-version")
                .output()
                .unwrap();
            assert!(result.status.success());
            assert!(result
                .stdout
                .starts_with(format!("{name} version 8.1.4 ").as_bytes()));
        }
    }

    fn aac_lc_track(rate: u32, duration: String) -> Track {
        Track {
            index: 0,
            codec_type: "audio".into(),
            codec_name: Some("aac".into()),
            profile: Some("LC".into()),
            sample_rate: Some(rate.to_string()),
            channels: Some(1),
            duration: Some(duration),
            disposition: Disposition::default(),
        }
    }

    fn recording_duration_within_limit(track: &Track, rate: u32, samples: u64) -> bool {
        DecodePolicy::Recording(RecordingOutput::Attachment).within_limit(track, rate, samples * 2)
    }

    #[test]
    fn mov_import_only_accepts_bounded_aac_lc_padding_at_three_hours() {
        let rate = 44_100;
        let limit = MAX_SECONDS * u64::from(rate);
        let mut track = aac_lc_track(rate, MAX_SECONDS.to_string());
        let last_packet_padding = 1024 - (limit % 1024);
        let exceeds_limit = (limit + last_packet_padding) * 2;
        assert!(DecodePolicy::MovImport.within_limit(&track, rate, exceeds_limit));
        assert!(!DecodePolicy::Strict.within_limit(&track, rate, exceeds_limit));
        assert!(!DecodePolicy::MovImport.within_limit(&track, rate, (limit + 1024 + 45) * 2));
        for duration in ["10799.9", "10800.001", "NaN", "inf", "0"] {
            track.duration = Some(duration.into());
            assert!(!DecodePolicy::MovImport.within_limit(&track, rate, exceeds_limit));
        }
        track.duration = None;
        assert!(!DecodePolicy::MovImport.within_limit(&track, rate, exceeds_limit));
        track.duration = Some(MAX_SECONDS.to_string());
        track.profile = Some("HE-AAC".into());
        assert!(!DecodePolicy::MovImport.within_limit(&track, rate, exceeds_limit));
        track.profile = Some("LC".into());
        track.codec_name = Some("pcm_s16le".into());
        assert!(!DecodePolicy::MovImport.within_limit(&track, rate, (limit + 1) * 2));
    }

    #[test]
    fn shared_probe_enforces_kakdela_stream_channel_and_sample_rate_limits() {
        let inspect = |streams: usize, channels: u32, rate: u32| {
            let streams: Vec<_> = (0..streams)
                .map(|index| {
                    serde_json::json!({
                        "index": index,
                        "codec_type": "audio",
                        "codec_name": "pcm_s16le",
                        "sample_rate": rate.to_string(),
                        "channels": channels,
                    })
                })
                .collect();
            let payload = serde_json::json!({
                "format": {"format_name":"mov,mp4"},
                "streams": streams,
            });
            parse_probe(&serde_json::to_vec(&payload).unwrap(), "mov", "mov")
        };
        assert_eq!(
            inspect(64, 32, 1).unwrap().track.unwrap().rate().unwrap(),
            1
        );
        assert_eq!(
            inspect(64, 32, 384_000)
                .unwrap()
                .track
                .unwrap()
                .rate()
                .unwrap(),
            384_000
        );
        assert!(matches!(inspect(65, 32, 384_000), Err(Error::AudioInvalid)));
        assert!(matches!(inspect(64, 33, 384_000), Err(Error::AudioInvalid)));
        assert!(matches!(inspect(64, 0, 384_000), Err(Error::AudioInvalid)));
        assert!(matches!(
            inspect(64, 32, 384_001),
            Err(Error::AudioUnsupported)
        ));
        assert!(matches!(inspect(64, 32, 0), Err(Error::AudioUnsupported)));
    }

    #[test]
    fn recording_save_only_allows_bounded_aac_lc_padding() {
        let rate = 48_000;
        let limit = RECORDING_MAX_SECONDS * u64::from(rate);
        let mut track = aac_lc_track(rate, RECORDING_MAX_SECONDS.to_string());
        assert!(recording_duration_within_limit(
            &track,
            rate,
            limit + 1024 + 48
        ));
        assert!(!recording_duration_within_limit(
            &track,
            rate,
            limit + 1024 + 49
        ));

        // Above the strict boundary, these track values cannot justify padding.
        for duration in [
            MAX_SECONDS.to_string(),
            format!("{RECORDING_MAX_SECONDS}.001"),
            "NaN".into(),
        ] {
            track.duration = Some(duration);
            assert!(recording_duration_within_limit(&track, rate, limit));
            assert!(!recording_duration_within_limit(&track, rate, limit + 1));
        }
        track.duration = Some(RECORDING_MAX_SECONDS.to_string());
        track.profile = Some("HE-AAC".into());
        assert!(recording_duration_within_limit(&track, rate, limit));
        assert!(!recording_duration_within_limit(&track, rate, limit + 1));
        track.codec_name = Some("opus".into());
        track.profile = None;
        assert!(recording_duration_within_limit(&track, rate, limit));
        assert!(!recording_duration_within_limit(&track, rate, limit + 1));
    }

    #[test]
    fn recording_save_accepts_aac_padding_at_24_khz_boundary() {
        let rate = 24_000;
        let track = aac_lc_track(rate, "10800.998875".into());
        assert!(recording_duration_within_limit(&track, rate, 259_225_020));
        assert!(recording_duration_within_limit(&track, rate, 259_225_021));
        assert!(!recording_duration_within_limit(&track, rate, 259_225_022));
    }

    #[test]
    fn recording_save_rejects_aac_padding_at_96_khz_boundary() {
        let rate = 96_000;
        let track = aac_lc_track(rate, "10800.991".into());
        assert!(recording_duration_within_limit(&track, rate, 1_036_896_255));
        assert!(!recording_duration_within_limit(
            &track,
            rate,
            1_036_896_256
        ));
        assert!(!recording_duration_within_limit(
            &track,
            rate,
            1_036_896_257
        ));
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Fixture {
        name: String,
        expected_hz: Option<i32>,
    }

    fn fixtures() -> PathBuf {
        std::env::var_os("PLUMB_TEST_MEDIA_CORPUS")
            .expect("generate PLUMB_TEST_MEDIA_CORPUS using scripts/media-corpus.mjs")
            .into()
    }

    fn tone(pcm: &[u8]) -> i32 {
        assert!((28_800..=35_200).contains(&pcm.len()), "{}", pcm.len());
        let samples: Vec<_> = pcm
            .as_chunks::<2>()
            .0
            .iter()
            .copied()
            .map(i16::from_le_bytes)
            .collect();
        2 * samples[4000..=12000]
            .windows(2)
            .filter(|pair| pair[0] <= 0 && pair[1] > 0)
            .count() as i32
    }

    #[test]
    #[ignore = "requires synthetic cases.json corpus"]
    fn corpus_editor_and_chat_decode_the_selected_signal() {
        let root = fixtures();
        let workspace = tempfile::tempdir().unwrap();
        let cases: Vec<Fixture> =
            serde_json::from_slice(&fs::read(root.join("cases.json")).unwrap()).unwrap();
        for case in cases {
            let path = root.join(&case.name);
            let ext = path.extension().unwrap().to_str().unwrap();
            let open = || File::open(&path).unwrap();
            let normalized = normalize(
                open(),
                ext,
                workspace.path(),
                tempfile::tempfile().unwrap(),
                || true,
            );
            match case.expected_hz {
                Some(expected) => {
                    let mut master = normalized.unwrap_or_else(|e| panic!("{}: {e:?}", case.name));
                    let track = probe(&mut master, "m4a", &mut || Ok(()))
                        .unwrap()
                        .track
                        .unwrap();
                    let mut actual = Vec::new();
                    pcm(&mut master, &track, Some(16000), &mut || Ok(()), |bytes| {
                        actual.extend_from_slice(bytes);
                        Ok(())
                    })
                    .unwrap();
                    assert!(
                        (tone(&actual) - expected).abs() <= 6,
                        "editor {}",
                        case.name
                    );
                    if !matches!(ext, "mkv" | "avi") {
                        let chat = || {
                            let mut parts = Vec::new();
                            assert!(
                                chat_pcm(
                                    &mut open(),
                                    ext,
                                    || Ok(()),
                                    |wav| {
                                        parts.push(wav);
                                        Ok::<(), ()>(())
                                    }
                                )
                                .is_ok_and(|audio| audio),
                                "Chat {}",
                                case.name
                            );
                            parts
                        };
                        let first = chat();
                        assert_eq!(first, chat(), "two-pass checkpoint {}", case.name);
                        assert_eq!(first.len(), 1);
                        assert!(
                            (tone(&first[0][44..]) - expected).abs() <= 6,
                            "Chat {}",
                            case.name
                        );
                    }
                }
                None if case.name == "no-audio.mp4" => {
                    assert!(matches!(normalized, Err(Error::AudioNoTrack)));
                    assert!(matches!(
                        chat_pcm(&mut open(), ext, || Ok(()), |_| Err(())),
                        Ok(false)
                    ));
                }
                None => {
                    assert!(matches!(normalized, Err(Error::AudioUnsupported)));
                    assert!(matches!(
                        chat_pcm(&mut open(), ext, || Ok(()), |_| Err(())),
                        Err(ChatDecodeError::Media(Error::AudioUnsupported))
                    ));
                }
            }
        }
        for name in [
            "false.mp4",
            "truncated.mp4",
            "damaged.mp4",
            "short-metadata.mkv",
        ] {
            let path = root.join(name);
            let open = || File::open(&path).unwrap();
            let ext = path.extension().unwrap().to_str().unwrap();
            let result = normalize(
                open(),
                ext,
                workspace.path(),
                tempfile::tempfile().unwrap(),
                || true,
            );
            if name == "short-metadata.mkv" {
                assert!(result.is_ok(), "{result:?}");
            } else {
                assert!(
                    matches!(result, Err(Error::AudioInvalid)),
                    "{name}: {result:?}"
                );
                assert!(
                    matches!(
                        chat_pcm(&mut open(), ext, || Ok(()), |_| Ok::<(), ()>(())),
                        Err(ChatDecodeError::Media(Error::AudioInvalid))
                    ),
                    "{name}"
                );
            }
        }
    }

    #[test]
    #[ignore = "requires media corpus generated with --limits"]
    fn corpus_exact_sample_and_input_limits() {
        let root = fixtures();
        let working = tempfile::tempdir().unwrap();
        for delta in [-1, 0, 1] {
            let mut input = File::open(root.join(format!("one-gib-{delta}.mp4"))).unwrap();
            let result = probe(&mut input, "mp4", &mut || Ok(()));
            assert_eq!(result.is_ok(), delta <= 0, "input delta {delta}");
            if delta > 0 {
                assert!(matches!(result, Err(Error::TooLarge)));
            }
            let input = File::open(root.join(format!("three-hours-{delta}.wav"))).unwrap();
            let output = normalize(
                input,
                "wav",
                working.path(),
                tempfile::tempfile().unwrap(),
                || true,
            );
            assert_eq!(
                output.is_ok(),
                delta <= 0,
                "sample delta {delta}: {output:?}"
            );
            if delta > 0 {
                assert!(matches!(output, Err(Error::TooLarge)));
            }
        }
    }

    #[test]
    #[ignore = "requires media corpus generated with --limits"]
    fn corpus_exact_gib_normalizes_the_selected_signal_and_cleans_up() {
        let root = fixtures();
        let working = tempfile::tempdir().unwrap();
        let start = Instant::now();
        let mut master = normalize(
            File::open(root.join("one-gib-0.mp4")).unwrap(),
            "mp4",
            working.path(),
            tempfile::tempfile().unwrap(),
            || true,
        )
        .unwrap();
        assert!(working.path().read_dir().unwrap().next().is_none());
        let track = probe(&mut master, "m4a", &mut || Ok(()))
            .unwrap()
            .track
            .unwrap();
        let mut actual = Vec::new();
        pcm(&mut master, &track, Some(16000), &mut || Ok(()), |bytes| {
            actual.extend_from_slice(bytes);
            Ok(())
        })
        .unwrap();
        assert!((tone(&actual) - 220).abs() <= 6);
        eprintln!(
            "Normalized {MAX_INPUT} input bytes in {:?}, output {} bytes",
            start.elapsed(),
            master.metadata().unwrap().len()
        );
    }

    #[test]
    #[ignore = "requires media corpus generated with --limits"]
    fn corpus_aac_lc_at_three_hours_uses_only_the_final_packet_allowance() {
        let root = fixtures();
        let working = tempfile::tempdir().unwrap();
        let mut source = File::open(root.join("three-hours-0.wav")).unwrap();
        let mut check = || Ok(());
        let track = probe(&mut source, "wav", &mut check)
            .unwrap()
            .track
            .unwrap();
        let mut aac = tempfile::tempfile().unwrap();
        let mut cmd = decode_command(&mut source, &track, false).unwrap();
        cmd.args([
            "-ar",
            "44100",
            "-c:a",
            "aac",
            "-profile:a",
            "aac_low",
            "-b:a",
            "64k",
            "-f",
            "ipod",
            "fd:",
        ])
        .stdout(aac.try_clone().unwrap());
        wait(&mut Process(cmd.spawn().unwrap()), &mut check).unwrap();
        let track = probe(&mut aac, "m4a", &mut check).unwrap().track.unwrap();
        assert!(matches!(
            pcm(&mut aac, &track, None, &mut check, |_| Ok(())),
            Err(Error::TooLarge)
        ));
        aac.rewind().unwrap();
        let master = normalize(
            aac,
            "mov",
            working.path(),
            tempfile::tempfile().unwrap(),
            || true,
        )
        .unwrap();
        assert!(master.metadata().unwrap().len() <= MAX_MASTER);
        assert!(working.path().read_dir().unwrap().next().is_none());
    }

    #[test]
    fn cancelled_before_reading_media() {
        let dir = tempfile::tempdir().unwrap();
        let mut input = tempfile::tempfile_in(dir.path()).unwrap();
        input.write_all(&[0; 8]).unwrap();
        input.rewind().unwrap();
        assert!(matches!(
            normalize(
                input,
                "mp4",
                dir.path(),
                tempfile::tempfile().unwrap(),
                || false
            ),
            Err(Error::AudioCancelled)
        ));
    }
}
