use super::*;
use std::{fs, path::PathBuf, process::Command, sync::Barrier};

fn frame(id: Uuid, sequence: u32, chunk: &[u8]) -> Vec<u8> {
    let mut bytes = id.to_string().into_bytes();
    bytes.extend_from_slice(&sequence.to_le_bytes());
    bytes.extend_from_slice(chunk);
    bytes
}

#[test]
fn rejects_stale_id_and_seals_on_gap() {
    let root = tempfile::tempdir().unwrap();
    let recordings = Recordings::default();
    assert!(matches!(
        recordings.begin(root.path(), "../wav".into()),
        Err(Error::Invalid)
    ));
    let id = recordings.begin(root.path(), "webm".into()).unwrap();
    assert!(matches!(
        recordings.append(&frame(Uuid::new_v4(), 0, b"wrong")),
        Err(Error::Missing)
    ));
    assert!(matches!(recordings.append(b"short"), Err(Error::Invalid)));
    recordings.append(&frame(id, 0, b"good")).unwrap();
    assert!(matches!(
        recordings.append(&frame(id, 2, b"gap")),
        Err(Error::Conflict)
    ));
    assert!(matches!(
        recordings.append(&frame(id, 1, b"late")),
        Err(Error::Conflict)
    ));
    let mut slot = recordings.slot().unwrap();
    let mut bytes = Vec::new();
    current(&mut slot, id)
        .unwrap()
        .input(root.path())
        .unwrap()
        .read_to_end(&mut bytes)
        .unwrap();
    assert_eq!(bytes, b"good");
}

#[test]
fn disk_limit_and_memory_fallback_are_bounded() {
    let root = tempfile::tempdir().unwrap();
    let recordings = Recordings::default();
    let id = recordings
        .begin(&root.path().join("unavailable"), "m4a".into())
        .unwrap();
    let data = vec![2; MAX_CHUNK];
    for sequence in 0..2 {
        recordings.append(&frame(id, sequence, &data)).unwrap();
    }
    assert!(matches!(
        recordings.append(&frame(id, 2, b"x")),
        Err(Error::TooLarge)
    ));
    {
        let mut slot = recordings.slot().unwrap();
        let draft = current(&mut slot, id).unwrap();
        let Spool::Memory(bytes) = &draft.spool else {
            panic!("expected memory fallback");
        };
        assert_eq!(bytes.len(), MAX_MEMORY);
        assert!(bytes.iter().all(|&b| b == 2));
    }
    recordings.discard(id).unwrap();

    let id = recordings.begin(root.path(), "ogg".into()).unwrap();
    assert!(matches!(
        recordings.append(&frame(id, 0, &vec![0; MAX_CHUNK + 1])),
        Err(Error::TooLarge)
    ));
    recordings.discard(id).unwrap();

    let id = recordings.begin(root.path(), "ogg".into()).unwrap();
    let mut slot = recordings.slot().unwrap();
    let draft = current(&mut slot, id).unwrap();
    assert!(matches!(draft.spool, Spool::Disk(_)));
    draft.committed = MAX_DISK - 1;
    let chunk = frame(id, 0, b"z");
    draft.append(&chunk[ID_LEN..], commit_chunk).unwrap();
    assert!(matches!(
        draft.append(&frame(id, 1, b"z")[ID_LEN..], |_, _| {
            panic!("overflow reached disk")
        }),
        Err(Error::TooLarge)
    ));
    assert_eq!(draft.committed, MAX_DISK);
}

#[test]
fn partial_write_and_untrimmed_tail_cannot_extend_the_prefix() {
    let root = tempfile::tempdir().unwrap();
    let recordings = Recordings::default();
    let id = recordings.begin(root.path(), "webm".into()).unwrap();
    recordings.append(&frame(id, 0, b"abc")).unwrap();
    {
        let mut slot = recordings.slot().unwrap();
        let draft = current(&mut slot, id).unwrap();
        let result = draft.append(&frame(id, 1, b"def")[ID_LEN..], |file, data| {
            file.write_all(&data[..2])?;
            Err(io::ErrorKind::StorageFull.into())
        });
        assert!(matches!(result, Err(Error::File)));
        assert_eq!(draft.next, 1);
        let Spool::Disk(file) = &mut draft.spool else {
            panic!("expected disk spool");
        };
        assert_eq!(file.metadata().unwrap().len(), 3);
        // Model a failed truncate that left bytes after the acknowledged end.
        file.seek(io::SeekFrom::End(0)).unwrap();
        file.write_all(b"de").unwrap();
        let mut input = draft.input(root.path()).unwrap();
        input.rewind().unwrap();
        let mut prefix = Vec::new();
        input.read_to_end(&mut prefix).unwrap();
        assert_eq!(prefix, b"abc");
    }
    assert!(matches!(
        recordings.append(&frame(id, 1, b"def")),
        Err(Error::Conflict)
    ));
    recordings.discard(id).unwrap();
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 0);
}

#[test]
fn concurrent_begin_and_busy_draft_operations_are_fenced() {
    let root = tempfile::tempdir().unwrap();
    let recordings = Recordings::default();
    let start = Barrier::new(2);
    let id = std::thread::scope(|scope| {
        let begin = || {
            start.wait();
            recordings.begin(root.path(), "webm".into())
        };
        let other = scope.spawn(begin);
        match (begin(), other.join().unwrap()) {
            (Ok(id), Err(Error::Conflict)) | (Err(Error::Conflict), Ok(id)) => id,
            results => panic!("unexpected results: {results:?}"),
        }
    });
    let _operation = recordings.slot().unwrap();
    assert!(matches!(recordings.discard(id), Err(Error::Conflict)));
    assert!(matches!(
        recordings.append(&frame(id, 0, b"bytes")),
        Err(Error::Conflict)
    ));
}

fn fixture(root: &Path, extension: &str) -> Vec<u8> {
    let ffmpeg = PathBuf::from(
        std::env::var_os("PLUMB_TEST_RECORDING_ENCODER").expect("full FFmpeg executable"),
    );
    assert!(ffmpeg.is_absolute());
    let path = root.join(format!("synthetic.{extension}"));
    let options: &[&str] = match extension {
        "webm" => &[
            "-c:a",
            "libopus",
            "-live",
            "1",
            "-cluster_time_limit",
            "250",
        ],
        "m4a" => &[
            "-c:a",
            "aac",
            "-movflags",
            "+empty_moov+default_base_moof",
            "-frag_duration",
            "250000",
            "-f",
            "mp4",
        ],
        "ogg" => &["-c:a", "libopus", "-page_duration", "250000"],
        _ => unreachable!(),
    };
    assert!(Command::new(ffmpeg)
        .args([
            "-nostdin",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:sample_rate=48000:duration=2",
            "-threads",
            "1",
            "-b:a",
            "64k",
        ])
        .args(options)
        .arg(&path)
        .status()
        .unwrap()
        .success());
    fs::read(path).unwrap()
}

fn verify_tone(path: &Path) {
    let mut file = File::open(path).unwrap();
    let track = audio_media::probe(&mut file, "m4a", &mut || Ok(()))
        .unwrap()
        .track
        .unwrap();
    let mut decoded = Vec::new();
    let samples = audio_media::pcm(&mut file, &track, Some(16_000), &mut || Ok(()), |bytes| {
        decoded.extend_from_slice(bytes);
        Ok(())
    })
    .unwrap();
    assert!(
        (12_800..24_000).contains(&samples),
        "prefix samples: {samples}"
    );
    verify_half_second_tone(&decoded[6_400..22_400]);
}

fn verify_half_second_tone(pcm: &[u8]) {
    let samples: Vec<_> = pcm
        .as_chunks::<2>()
        .0
        .iter()
        .copied()
        .map(i16::from_le_bytes)
        .collect();
    let crossings = samples
        .windows(2)
        .filter(|pair| pair[0] <= 0 && pair[1] > 0)
        .count();
    assert!(
        (216..224).contains(&crossings),
        "half-second crossings: {crossings}"
    );
}

fn start_prefix(recordings: &Recordings, root: &Path, extension: &str, data: &[u8]) -> Uuid {
    let id = recordings.begin(root, extension.into()).unwrap();
    // Deliberately cut through the last page/cluster/fragment.
    let cut = data.len() * 5 / 8;
    for (sequence, chunk) in data[..cut].chunks(1024).enumerate() {
        recordings
            .append(&frame(id, sequence as u32, chunk))
            .unwrap();
    }
    id
}

#[test]
#[ignore = "requires PLUMB_TEST_RECORDING_ENCODER and the Plumb decoder sidecars"]
fn recording_recovers_playable_webm_mp4_and_ogg_prefixes() {
    let root = tempfile::tempdir().unwrap();
    let recordings = Recordings::default();
    for extension in ["webm", "m4a", "ogg"] {
        let data = fixture(root.path(), extension);
        let id = start_prefix(&recordings, root.path(), extension, &data);
        assert!(matches!(
            recordings.append(&frame(id, 0, b"late")),
            Err(Error::Conflict)
        ));
        let target = root.path().join("export.m4a");
        current(&mut recordings.slot().unwrap(), id)
            .unwrap()
            .download(&target)
            .unwrap();
        verify_tone(&target);
        recordings.discard(id).unwrap();
    }

    let target = root.path().join("export.m4a");
    let original = fs::read(&target).unwrap();
    // Windows keeps the draft's directory entry until the last handle closes.
    // Check export cleanup while the failed draft is still available for retry.
    let drafts = tempfile::tempdir().unwrap();
    let id = recordings.begin(drafts.path(), "webm".into()).unwrap();
    recordings.append(&frame(id, 0, b"not audio")).unwrap();
    assert!(matches!(
        current(&mut recordings.slot().unwrap(), id)
            .unwrap()
            .download(&target),
        Err(Error::AudioInvalid)
    ));
    assert_eq!(fs::read(&target).unwrap(), original);
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 4);
    let mut retained = Vec::new();
    current(&mut recordings.slot().unwrap(), id)
        .unwrap()
        .input(drafts.path())
        .unwrap()
        .read_to_end(&mut retained)
        .unwrap();
    assert_eq!(retained, b"not audio");
    recordings.discard(id).unwrap();
    assert_eq!(fs::read_dir(drafts.path()).unwrap().count(), 0);
}

#[test]
#[ignore = "requires PLUMB_TEST_RECORDING_ENCODER and the Plumb decoder sidecars"]
fn recording_retries_publication_and_discard_preserves_attachments() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("library");
    let store = Store::open(root.clone()).unwrap();
    let old = store.import_bytes("previous.txt", b"existing").unwrap();
    let recordings = Recordings::default();
    let data = fixture(base.path(), "webm");
    let id = start_prefix(&recordings, &root, "webm", &data);
    store.db.execute_batch(
        "CREATE TEMP TRIGGER fail_recording BEFORE INSERT ON attachments BEGIN SELECT RAISE(ABORT, 'fixture'); END;",
    ).unwrap();
    let publish = |prepared| store.publish_audio(prepared, || true);
    let item = {
        let mut slot = recordings.slot().unwrap();
        let draft = current(&mut slot, id).unwrap();
        assert!(draft.save(&root, publish).is_err());
        assert_eq!(fs::read_dir(root.join("media")).unwrap().count(), 1);
        store
            .db
            .execute_batch("DROP TRIGGER fail_recording;")
            .unwrap();
        let saved = draft.save(&root, publish).unwrap();
        let retry = draft
            .save(&root, |_| panic!("duplicate publication"))
            .unwrap();
        assert_eq!(saved.id, retry.id);
        draft.download(&base.path().join("retry.m4a")).unwrap();
        saved
    };
    recordings.discard(id).unwrap();
    assert_eq!(fs::read_dir(root.join("media")).unwrap().count(), 2);
    drop(store);
    let reopened = Store::open(root.clone()).unwrap();
    reopened.attachment(&old.id).unwrap();
    reopened.attachment(&item.id).unwrap();
    verify_tone(&root.join("media").join(item.filename));
}

const THREE_HOURS: u64 = 10_800;
const SOURCE_RATE: u64 = 48_000;

fn boundary_opus(path: &Path, samples: u64) {
    let ffmpeg = PathBuf::from(
        std::env::var_os("PLUMB_TEST_RECORDING_ENCODER").expect("full FFmpeg executable"),
    );
    assert!(ffmpeg.is_absolute());

    assert!(Command::new(&ffmpeg)
        .args(["-nostdin", "-v", "error", "-f", "lavfi", "-i"])
        .arg(format!("sine=frequency=440:sample_rate={SOURCE_RATE}"))
        .args([
            "-af",
            &format!("atrim=end_sample={samples}"),
            "-threads",
            "1"
        ])
        .args(["-c:a", "libopus", "-b:a", "32k", "-vbr", "off"])
        .arg(path)
        .status()
        .unwrap()
        .success());
}

fn append_ogg(recordings: &Recordings, root: &Path, source: File) -> Uuid {
    let id = recordings.begin(root, "ogg".into()).unwrap();
    let mut source = io::BufReader::with_capacity(1 << 20, source);
    let mut sequence = 0;
    loop {
        let chunk = io::BufRead::fill_buf(&mut source).unwrap();
        if chunk.is_empty() {
            break;
        }
        recordings.append(&frame(id, sequence, chunk)).unwrap();
        let len = chunk.len();
        io::BufRead::consume(&mut source, len);
        sequence += 1;
    }
    id
}

fn verify_three_hour_master(path: &Path) {
    const MASTER_RATE: u64 = 44_100;
    let mut file = File::open(path).unwrap();
    let track = audio_media::probe(&mut file, "m4a", &mut || Ok(()))
        .unwrap()
        .track
        .unwrap();
    let mut seen = 0;
    let mut tone = Vec::new();
    // Inspect half a second near the end without retaining the PCM.
    let start = (THREE_HOURS - 1) * MASTER_RATE * 2;
    let end = start + MASTER_RATE;
    let decoded = audio_media::pcm(&mut file, &track, None, &mut || Ok(()), |chunk| {
        let next = seen + chunk.len() as u64;
        if seen < end && next > start {
            tone.extend_from_slice(
                &chunk[start.saturating_sub(seen) as usize..(end.min(next) - seen) as usize],
            );
        }
        seen = next;
        Ok(())
    })
    .unwrap();
    println!("decoded master samples: {decoded}");
    let max_samples = THREE_HOURS * MASTER_RATE;
    assert!((max_samples - MASTER_RATE / 10..=max_samples).contains(&decoded));
    assert_eq!(tone.len() as u64, MASTER_RATE);
    verify_half_second_tone(&tone);
}

#[test]
#[ignore = "requires two three-hour synthetic recordings and the Plumb decoder sidecars"]
fn recording_recovers_at_and_beyond_three_hours() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("library");
    let store = Store::open(root.clone()).unwrap();
    let recordings = Recordings::default();

    // Exercise both the exact sample limit and one delayed 20 ms Opus packet.
    for extra in [960, 0] {
        let path = base.path().join(format!("boundary-{extra}.ogg"));
        let samples = THREE_HOURS * SOURCE_RATE + extra;
        boundary_opus(&path, samples);
        let mut source = File::open(path).unwrap();
        let track = audio_media::probe(&mut source, "ogg", &mut || Ok(()))
            .unwrap()
            .track
            .unwrap();
        let counted = audio_media::pcm(&mut source, &track, None, &mut || Ok(()), |_| Ok(()));
        if extra == 0 {
            assert_eq!(counted.unwrap(), samples);
        } else {
            assert!(matches!(counted, Err(Error::TooLarge)));
        }
        source.rewind().unwrap();

        let id = append_ogg(&recordings, &root, source);
        let target = base.path().join(format!("download-{extra}.m4a"));
        let item = {
            let mut slot = recordings.slot().unwrap();
            let draft = current(&mut slot, id).unwrap();
            if extra > 0 {
                let failed = draft.save(&root, |_| Err(Error::Conflict));
                assert!(matches!(failed, Err(Error::Conflict)), "{failed:?}");
            }
            draft.download(&target).unwrap();
            let saved = draft
                .save(&root, |prepared| store.publish_audio(prepared, || true))
                .unwrap();
            let retry = draft
                .save(&root, |_| panic!("duplicate publication"))
                .unwrap();
            assert_eq!(saved.id, retry.id);
            saved
        };

        recordings.discard(id).unwrap();
        verify_three_hour_master(&target);
        verify_three_hour_master(&root.join("media").join(item.filename));
    }
}

#[test]
#[ignore = "requires two three-hour synthetic recordings and the Plumb decoder sidecars"]
fn recording_save_enforces_one_second_tail_and_download_recovers() {
    let base = tempfile::tempdir().unwrap();
    let root = base.path().join("library");
    let store = Store::open(root.clone()).unwrap();
    let recordings = Recordings::default();
    let media = root.join("media");

    for extra in [SOURCE_RATE, SOURCE_RATE + 960] {
        let path = base.path().join(format!("save-tail-{extra}.ogg"));
        boundary_opus(&path, THREE_HOURS * SOURCE_RATE + extra);
        let source = File::open(&path).unwrap();
        let size = source.metadata().unwrap().len();
        let id = append_ogg(&recordings, &root, source);
        let mut slot = recordings.slot().unwrap();
        let draft = current(&mut slot, id).unwrap();
        if extra == SOURCE_RATE {
            let item = draft
                .save(&root, |prepared| store.publish_audio(prepared, || true))
                .unwrap();
            verify_three_hour_master(&media.join(item.filename));
        } else {
            for _ in 0..2 {
                let failed = draft.save(&root, |_| panic!("overlong draft reached publication"));
                assert!(matches!(failed, Err(Error::TooLarge)), "{failed:?}");
            }
            assert!(draft.saved.is_none());
            assert_eq!(draft.committed as u64, size);
            assert_eq!(fs::read_dir(&media).unwrap().count(), 1);
            let target = base.path().join("overlong-prefix.m4a");
            draft.download(&target).unwrap();
            verify_three_hour_master(&target);

            // The download must preserve the confirmed source bytes.
            let mut prefix = draft.input(base.path()).unwrap();
            let mut original = File::open(&path).unwrap();
            let mut actual = vec![0; 64 * 1024];
            let mut expected = vec![0; actual.len()];
            let mut remaining = size;
            while remaining > 0 {
                let len = remaining.min(actual.len() as u64) as usize;
                original.read_exact(&mut expected[..len]).unwrap();
                prefix.read_exact(&mut actual[..len]).unwrap();
                assert_eq!(actual[..len], expected[..len]);
                remaining -= len as u64;
            }
            assert_eq!(prefix.read(&mut actual).unwrap(), 0);
        }
        drop(slot);
        recordings.discard(id).unwrap();
    }
}

#[test]
#[ignore = "requires an empty dedicated 8-128 MiB volume and an independent output volume"]
fn recording_exhausted_volume_downloads_and_retries() {
    let volume =
        PathBuf::from(std::env::var_os("PLUMB_TEST_SMALL_VOLUME").expect("dedicated test volume"));
    let spare = PathBuf::from(
        std::env::var_os("PLUMB_TEST_RECORDING_OUTPUT_VOLUME").expect("dedicated output volume"),
    );
    assert!(volume.is_absolute() && spare.is_absolute());
    crate::media::directory(&volume).unwrap();
    crate::media::directory(&spare).unwrap();
    assert_eq!(fs::read_dir(&volume).unwrap().count(), 0);
    assert_ne!(
        volume.canonicalize().unwrap(),
        spare.canonicalize().unwrap()
    );
    let limited = tempfile::tempdir_in(volume).unwrap();
    let output = tempfile::tempdir_in(spare).unwrap();
    let root = limited.path().join("library");
    let store = Store::open(root.clone()).unwrap();
    let data = fixture(output.path(), "m4a");
    let recordings = Recordings::default();
    let id = start_prefix(&recordings, &root, "m4a", &data);

    let mut pressure = tempfile::tempfile_in(limited.path()).unwrap();
    let block = vec![42; 1 << 20];
    let error = (0..129)
        .try_for_each(|_| pressure.write_all(&block))
        .unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::StorageFull);
    assert!(pressure.metadata().unwrap().len() >= 4 << 20);
    {
        let mut slot = recordings.slot().unwrap();
        let draft = current(&mut slot, id).unwrap();
        assert!(matches!(
            draft.append(
                &frame(id, draft.next, &vec![2; MAX_CHUNK])[ID_LEN..],
                commit_chunk
            ),
            Err(Error::File)
        ));
        let target = output.path().join("recovered.m4a");
        draft.download(&target).unwrap();
        verify_tone(&target);
        drop(pressure);
        let item = draft
            .save(&root, |prepared| store.publish_audio(prepared, || true))
            .unwrap();
        store.attachment(&item.id).unwrap();
    }
    recordings.discard(id).unwrap();
}
