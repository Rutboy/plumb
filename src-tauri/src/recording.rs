use crate::{
    audio_media,
    model::{Attachment, Error, Result},
    Store,
};
use std::{
    fs::File,
    io::{self, Read, Seek, Write},
    path::Path,
    sync::{Mutex, MutexGuard, TryLockError},
};
use uuid::Uuid;

const MAX_CHUNK: usize = 8 << 20;
const MAX_DISK: usize = 128 << 20;
const MAX_MEMORY: usize = 16 << 20;
const ID_LEN: usize = 36;
pub(crate) const DOWNLOAD_NAME: &str = "recording.m4a";

#[derive(Default)]
pub(crate) struct Recordings(Mutex<Option<Draft>>);

enum Spool {
    Disk(File),
    Memory(Vec<u8>),
}

pub(crate) struct Draft {
    id: Uuid,
    extension: String,
    spool: Spool,
    committed: usize,
    next: u32,
    sealed: bool,
    saved: Option<Attachment>,
}

impl Recordings {
    pub(crate) fn slot(&self) -> Result<MutexGuard<'_, Option<Draft>>> {
        self.0.try_lock().map_err(|error| match error {
            TryLockError::WouldBlock => Error::Conflict,
            TryLockError::Poisoned(_) => Error::File,
        })
    }

    pub(crate) fn begin(&self, root: &Path, extension: String) -> Result<Uuid> {
        if !matches!(extension.as_str(), "webm" | "m4a" | "ogg") {
            return Err(Error::Invalid);
        }
        let mut slot = self.slot()?;
        if slot.is_some() {
            return Err(Error::Conflict);
        }
        let id = Uuid::new_v4();
        let spool = tempfile::tempfile_in(root)
            .map(Spool::Disk)
            .unwrap_or_else(|_| Spool::Memory(Vec::new()));
        *slot = Some(Draft {
            id,
            extension,
            spool,
            committed: 0,
            next: 0,
            sealed: false,
            saved: None,
        });
        Ok(id)
    }

    pub(crate) fn append(&self, frame: &[u8]) -> Result<()> {
        let wire_id = frame.get(..ID_LEN).ok_or(Error::Invalid)?;
        let id = Uuid::try_parse_ascii(wire_id).map_err(|_| Error::Invalid)?;
        let mut slot = self.slot()?;
        current(&mut slot, id)?.append(&frame[ID_LEN..], commit_chunk)
    }

    pub(crate) fn discard(&self, id: Uuid) -> Result<()> {
        let mut slot = self.slot()?;
        current(&mut slot, id)?;
        *slot = None;
        Ok(())
    }
}

pub(crate) fn current(slot: &mut Option<Draft>, id: Uuid) -> Result<&mut Draft> {
    slot.as_mut()
        .filter(|draft| draft.id == id)
        .ok_or(Error::Missing)
}

fn commit_chunk(file: &mut File, data: &[u8]) -> io::Result<()> {
    file.write_all(data)?;
    file.sync_all()
}

impl Draft {
    fn append(
        &mut self,
        frame: &[u8],
        commit: impl FnOnce(&mut File, &[u8]) -> io::Result<()>,
    ) -> Result<()> {
        if self.sealed {
            return Err(Error::Conflict);
        }
        let result = self.append_chunk(frame, commit);
        if result.is_err() {
            self.sealed = true;
        }
        result
    }

    fn append_chunk(
        &mut self,
        frame: &[u8],
        commit: impl FnOnce(&mut File, &[u8]) -> io::Result<()>,
    ) -> Result<()> {
        let (seq, data) = frame.split_at_checked(4).ok_or(Error::Invalid)?;
        let sequence = u32::from_le_bytes(seq.try_into().map_err(|_| Error::Invalid)?);
        if sequence != self.next {
            return Err(Error::Conflict);
        }
        if data.is_empty() {
            return Err(Error::Invalid);
        }
        let limit = match self.spool {
            Spool::Disk(_) => MAX_DISK,
            Spool::Memory(_) => MAX_MEMORY,
        };
        if data.len() > MAX_CHUNK || data.len() > limit - self.committed {
            return Err(Error::TooLarge);
        }
        match &mut self.spool {
            Spool::Disk(file) => {
                if let Err(error) = commit(file, data) {
                    // The logical end remains authoritative even if rollback
                    // also fails, for example on a disconnected filesystem.
                    let _ = file.set_len(self.committed as u64);
                    return Err(error.into());
                }
            }
            Spool::Memory(bytes) => {
                bytes
                    .try_reserve_exact(data.len())
                    .map_err(|_| Error::File)?;
                bytes.extend_from_slice(data);
            }
        }
        self.committed += data.len();
        self.next += 1;
        Ok(())
    }

    fn input(&self, scratch: &Path) -> Result<File> {
        if self.committed == 0 {
            return Err(Error::AudioInvalid);
        }
        match &self.spool {
            Spool::Disk(file) => {
                let mut file = file.try_clone()?;
                file.rewind()?;
                let expected = self.committed as u64;
                let physical = file.metadata()?.len();
                if physical < expected {
                    return Err(Error::File);
                }
                if physical == expected {
                    return Ok(file);
                }
                let mut prefix = tempfile::tempfile_in(scratch)?;
                if io::copy(&mut file.take(expected), &mut prefix)? != expected {
                    return Err(Error::File);
                }
                Ok(prefix)
            }
            Spool::Memory(bytes) => {
                let mut input = tempfile::tempfile_in(scratch)?;
                input.write_all(bytes)?;
                Ok(input)
            }
        }
    }

    fn prepare(&mut self, root: &Path) -> Result<crate::media::PreparedAudio> {
        self.sealed = true;
        let input = self.input(root)?;
        Store::stage_audio(root, DOWNLOAD_NAME.into(), |output| {
            audio_media::recover_recording(
                input,
                &self.extension,
                output,
                audio_media::RecordingOutput::Attachment,
            )
        })
    }

    pub(crate) fn save(
        &mut self,
        root: &Path,
        publish: impl FnOnce(crate::media::PreparedAudio) -> Result<Attachment>,
    ) -> Result<Attachment> {
        if let Some(item) = &self.saved {
            return Ok(item.clone());
        }
        let item = publish(self.prepare(root)?)?;
        self.saved = Some(item.clone());
        Ok(item)
    }

    pub(crate) fn download(&mut self, target: &Path) -> Result<()> {
        self.sealed = true;
        let parent = target.parent().ok_or(Error::Invalid)?;
        let input = self.input(parent)?;
        let staged = tempfile::Builder::new()
            .prefix(".plumb-recording-")
            .tempfile_in(parent)?;
        let finished = audio_media::recover_recording(
            input,
            &self.extension,
            staged.reopen()?,
            audio_media::RecordingOutput::Download,
        )?;
        finished.sync_all()?;
        drop(finished);
        staged.persist(target).map_err(|_| Error::File)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests;
