//! Streaming mono PCM preparation. No derivative or intermediate files.
use super::{Error, Result};
use symphonia::core::{
    codecs::audio::well_known::CODEC_ID_OPUS,
    formats::TrackType,
    io::{MediaSource, MediaSourceStream},
};
const BAD: Error = Error::Media;
const RATE: usize = 16000;
const MINUTE: usize = 60 * RATE;

pub(super) fn wav(samples: &[i16]) -> Vec<u8> {
    let size = (samples.len() * 2) as u32;
    let mut out = Vec::with_capacity(size as usize + 44);
    out.extend(b"RIFF");
    out.extend((36 + size).to_le_bytes());
    out.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    out.extend((RATE as u32).to_le_bytes());
    out.extend((2 * RATE as u32).to_le_bytes());
    out.extend(b"\x02\0\x10\0data");
    out.extend(size.to_le_bytes());
    for s in samples {
        out.extend(s.to_le_bytes())
    }
    out
}

pub(super) fn decode(
    source: Box<dyn MediaSource>,
    dictation: bool,
    check: impl FnMut() -> Result<()>,
    emit: impl FnMut(Vec<u8>) -> Result<()>,
) -> Result<()> {
    decode_checked(source, dictation, None, check, emit).map(|_| ())
}

pub(super) fn decode_checked(
    source: Box<dyn MediaSource>,
    dictation: bool,
    extension: Option<&str>,
    mut check: impl FnMut() -> Result<()>,
    mut emit: impl FnMut(Vec<u8>) -> Result<()>,
) -> Result<bool> {
    let mss = MediaSourceStream::new(source, Default::default());
    let mut reader = symphonia::default::get_probe()
        .probe(
            &Default::default(),
            mss,
            Default::default(),
            symphonia::core::meta::MetadataOptions::default()
                .limit_tag_bytes(symphonia::core::common::Limit::Maximum(64 * 1024))
                .limit_visual_bytes(symphonia::core::common::Limit::Maximum(0)),
        )
        .map_err(|_| BAD)?;
    if let Some(ext) = extension {
        use symphonia::core::formats::well_known::*;
        let container = reader.format_info().format;
        let expected = match ext {
            "mp3" => FORMAT_ID_MP3,
            "m4a" | "mov" | "mp4" => FORMAT_ID_ISOMP4,
            "aac" => FORMAT_ID_ADTS,
            "ogg" => FORMAT_ID_OGG,
            "webm" => FORMAT_ID_MKV,
            "wav" => FORMAT_ID_WAVE,
            "flac" => FORMAT_ID_FLAC,
            _ => return Err(BAD),
        };
        if expected != container || reader.tracks().len() > 32 {
            return Err(BAD);
        }
        if matches!(ext, "mov" | "mp4" | "webm")
            && reader.default_track(TrackType::Audio).is_none()
            && reader.default_track(TrackType::Video).is_some()
        {
            return Ok(false);
        }
    }
    let track = reader.default_track(TrackType::Audio).ok_or(BAD)?;
    let params = track
        .codec_params
        .as_ref()
        .and_then(|c| c.audio())
        .ok_or(BAD)?;
    let id = track.id;
    // Chromium MediaRecorder writes a streaming WebM segment and cluster
    // with unknown lengths. There is no final index or duration element.
    let streaming_webm = reader.format_info().format
        == symphonia::core::formats::well_known::FORMAT_ID_MKV
        && track.duration.is_none()
        && params.codec == CODEC_ID_OPUS;
    let mut opus = None;
    let mut decoder = None;
    if params.codec == CODEC_ID_OPUS {
        opus = Some(opus_decoder::OpusDecoder::new(48000, 1).map_err(|_| BAD)?);
    } else {
        decoder = Some(
            symphonia::default::get_codecs()
                .make_audio_decoder(params, &Default::default())
                .map_err(|_| BAD)?,
        );
    }
    let mut buf = Vec::<f32>::new();
    let mut frame = vec![0i16; 5760];
    let mut pcm = Vec::with_capacity(MINUTE);
    let mut total = 0usize;
    let limit = if dictation { 10 * MINUTE } else { 180 * MINUTE };
    let mut phase = 0;
    let mut sum = 0.;
    let mut count = 0;
    let mut packets = 0;
    loop {
        let packet = match reader.next_packet() {
            Ok(Some(packet)) => packet,
            Ok(None) => break,
            Err(symphonia::core::errors::Error::IoError(err))
                if streaming_webm
                    && total > 0
                    && err.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break
            }
            Err(_) => return Err(BAD),
        };
        packets += 1;
        if packets % 128 == 1 {
            check()?;
        }
        if packet.track_id != id {
            continue;
        }
        if packet.data.is_empty() || packet.data.len() > 8 * 1024 * 1024 {
            return Err(BAD);
        }
        buf.clear();
        let (rate, channels) = if let Some(opus) = &mut opus {
            let n = opus
                .decode(&packet.data, &mut frame, false)
                .map_err(|_| BAD)?;
            buf.extend(frame[..n].iter().map(|s| *s as f32 / 32768.));
            (48000, 1)
        } else {
            let audio = decoder
                .as_mut()
                .ok_or(BAD)?
                .decode(&packet)
                .map_err(|_| BAD)?;
            let spec = audio.spec();
            let rate = spec.rate() as usize;
            let channels = spec.channels().count();
            if !(8000..=384000).contains(&rate)
                || !(1..=16).contains(&channels)
                || audio.frames() > 1_048_576
            {
                return Err(BAD);
            }
            audio.copy_to_vec_interleaved(&mut buf);
            (rate, channels)
        };
        // Integrate channels and input samples across each output interval.
        for samples in buf.chunks_exact(channels) {
            sum += samples.iter().sum::<f32>() / channels as f32;
            count += 1;
            phase += RATE;
            if phase < rate {
                continue;
            }
            let sample = (sum / count as f32 * 32768.) as i16;
            sum = 0.;
            count = 0;
            while phase >= rate {
                phase -= rate;
                total += 1;
                if total > limit + if extension.is_some() { 0 } else { RATE } {
                    return Err(BAD);
                }
                if total > limit {
                    continue;
                }
                pcm.push(sample);
                if pcm.len() == MINUTE && !dictation {
                    emit(wav(&pcm))?;
                    pcm.clear();
                }
            }
        }
    }
    if total == 0 {
        return Err(BAD);
    }
    if dictation {
        let mut rest = pcm.as_slice();
        while rest.len() > MINUTE {
            let cut = (45 * RATE..MINUTE)
                .step_by(RATE / 10)
                .min_by_key(|i| {
                    rest[*i..*i + RATE / 10]
                        .iter()
                        .map(|x| i64::from(*x).pow(2))
                        .sum::<i64>()
                })
                .ok_or(BAD)?
                + RATE / 20;
            emit(wav(&rest[..cut]))?;
            rest = &rest[cut..];
        }
        emit(wav(rest))?;
    } else if !pcm.is_empty() {
        emit(wav(&pcm))?;
    }
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    #[test]
    fn cuts_exactly_once_and_chooses_quiet_window() {
        let mut samples = vec![42; MINUTE + RATE];
        samples[50 * RATE..50 * RATE + 1600].fill(0);
        for voice in [true, false] {
            let mut parts = vec![];
            decode(
                Box::new(Cursor::new(wav(&samples))),
                voice,
                || Ok(()),
                |p| {
                    parts.push(p);
                    Ok(())
                },
            )
            .unwrap();
            assert_eq!(parts.len(), 2);
            assert_eq!(
                parts[0].len(),
                44 + 2 * if voice { 50 * RATE + 800 } else { MINUTE }
            );
            assert_eq!(
                [&parts[0][44..], &parts[1][44..]].concat(),
                wav(&samples)[44..]
            );
        }
    }

    #[test]
    #[ignore = "full three-hour media pass"]
    fn three_hours_without_buffering_the_file() {
        use std::io::{Seek, Write};
        let mut file = tempfile::tempfile().unwrap();
        let mut header = wav(&[]);
        let size = (180 * MINUTE * 2) as u32;
        header[4..8].copy_from_slice(&(size + 36).to_le_bytes());
        header[40..44].copy_from_slice(&size.to_le_bytes());
        file.write_all(&header).unwrap();
        file.set_len(u64::from(size) + 44).unwrap();
        file.rewind().unwrap();
        let mut parts = 0;
        decode(
            Box::new(file),
            false,
            || Ok(()),
            |p| {
                assert_eq!(p.len(), 44 + MINUTE * 2);
                parts += 1;
                Ok(())
            },
        )
        .unwrap();
        assert_eq!(parts, 180);
    }

    #[test]
    #[ignore = "requires a synthetic WebView2 capture from the desktop smoke"]
    fn synthetic_webview_capture() {
        let path = std::path::PathBuf::from(std::env::var_os("PLUMB_TEST_LIBRARY").unwrap());
        assert!(path.join(".plumb-smoke-profile").is_file());
        let file = std::fs::read_dir(path.join("media"))
            .unwrap()
            .filter_map(|e| e.ok())
            .find(|e| e.path().extension().is_some_and(|ext| ext == "webm"))
            .unwrap();
        for voice in [false, true] {
            let mut emitted = 0;
            decode(
                Box::new(std::fs::File::open(file.path()).unwrap()),
                voice,
                || Ok(()),
                |p| {
                    assert!(p.len() > 44);
                    emitted += 1;
                    Ok(())
                },
            )
            .unwrap();
            assert!(emitted > 0);
        }
    }
}
