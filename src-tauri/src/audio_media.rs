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
const FORMATS: &str = "aac,avi,flac,matroska,webm,mov,mp3,ogg,wav";
const BUFFER: usize = 64 * 1024;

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

fn executable(name: &str) -> Result<PathBuf> {
    let name = format!("plumb-{name}{}", std::env::consts::EXE_SUFFIX);
    #[cfg(test)]
    if let Some(dir) = std::env::var_os("PLUMB_TEST_MEDIA_BIN") {
        return Ok(PathBuf::from(dir).join(name).canonicalize()?);
    }
    let exe = std::env::current_exe()?;
    let dir = exe.parent().ok_or(Error::File)?;
    #[cfg(test)]
    let dir = if dir.ends_with("deps") {
        dir.parent().ok_or(Error::File)?
    } else {
        dir
    };
    Ok(dir.join(name))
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
            "32",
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
            (Some(rate @ 8000..=384_000), Some(1..=16)) => Ok(rate),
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
    let probe: Probe = serde_json::from_slice(&response).map_err(|_| Error::AudioInvalid)?;
    if !probe
        .format
        .format_name
        .split(',')
        .any(|name| name == expected)
        || probe.streams.is_empty()
        || probe.streams.len() > 32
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

fn decode_command(input: &mut File, track: &Track) -> Result<Command> {
    let mut cmd = command("ffmpeg", input)?;
    cmd.args(["-nostdin", "-xerror", "-filter_threads", "1"])
        .args([
            "-threads",
            "1",
            "-err_detect",
            "explode",
            "-i",
            "fd:",
            "-map",
        ])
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
    let source_rate = track.rate()?;
    let rate = at_rate.unwrap_or(source_rate);
    let mut cmd = decode_command(input, track)?;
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
    let mut consume = consume;
    read_process(&mut cmd, check, |chunk| {
        bytes += chunk.len() as u64;
        if bytes > MAX_SECONDS * u64::from(rate) * 2 {
            return Err(Error::TooLarge);
        }
        consume(chunk)
    })?;
    if bytes == 0 || bytes % 2 != 0 {
        return Err(Error::AudioInvalid);
    }
    Ok(bytes / 2)
}

pub(crate) fn normalize(
    mut source: File,
    ext: &str,
    root: &Path,
    mut output: File,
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
    let track = probe(&mut input, ext, &mut check)?
        .track
        .ok_or(Error::AudioNoTrack)?;
    let samples = pcm(&mut input, &track, None, &mut check, |_| Ok(()))?;
    let duration = samples as f64 / f64::from(track.rate()?);
    let mut cmd = decode_command(&mut input, &track)?;
    // An audio-only conventional MP4 is seekable even for long recordings.
    // Reserve room for AAC priming and final packet padding at the limit,
    // including for the legacy decoder used by portable ZIP validation.
    if duration >= MAX_SECONDS as f64 - 0.050 {
        cmd.args(["-t", "10799.950"]);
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
    wait(&mut child, &mut check)?;
    if output.metadata()?.len() > MAX_MASTER {
        return Err(Error::TooLarge);
    }
    let master = probe(&mut output, "m4a", &mut check)?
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
        pcm(&mut output, &master, None, &mut check, |_| Ok(()))? as f64 / f64::from(master.rate()?);
    if (retained - duration).abs() > 0.15 {
        return Err(Error::AudioInvalid);
    }
    output.rewind()?;
    Ok(output)
}

pub(crate) const DECODER: &str = "ffmpeg-8.1.4";

pub(crate) enum ChatDecodeError<E> {
    Media(Error),
    Consumer(E),
}

pub(crate) fn chat_pcm<E>(
    input: &mut File,
    ext: &str,
    mut check: impl FnMut() -> Result<()>,
    mut emit: impl FnMut(Vec<u8>) -> std::result::Result<(), E>,
) -> std::result::Result<bool, ChatDecodeError<E>> {
    let Some(track) = probe(input, ext, &mut check)
        .map_err(ChatDecodeError::Media)?
        .track
    else {
        return Ok(false);
    };
    const RATE: u32 = 16000;
    const MINUTE: usize = RATE as usize * 60 * 2;
    let mut part = Vec::with_capacity(MINUTE);
    let mut consumer = None;
    let decoded = pcm(input, &track, Some(RATE), &mut check, |mut chunk| {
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
    Ok(true)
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
