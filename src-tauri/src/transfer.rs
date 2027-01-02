use super::*;
use crate::store::transfer::{publish, Body, Progress, Stage};
use std::{
    fs::File,
    io::{BufRead, BufReader, BufWriter, Read, Seek, SeekFrom, Write},
};
use store::valid_id;

const CHUNK: usize = 1024 * 1024;

// The transfer dialog owns one cancellable operation at a time. Never let
// an old command take a newer operation's bytes or progress handle.
struct Session {
    id: String,
    progress: Progress,
    packet: Option<File>,
    source: Option<File>,
    projected: Option<File>,
    projected_size: usize,
    projected_limit: usize,
    uploaded: usize,
    upload_limit: usize,
    exporting: bool,
    preview: Option<Stage>,
}
#[derive(Default)]
pub(super) struct Sessions(Mutex<Option<Session>>);
impl Sessions {
    fn access<T>(&self, id: &str, f: impl FnOnce(&mut Session) -> Result<T>) -> Result<T> {
        let mut active = self.0.lock().map_err(|_| Error::Database)?;
        let session = active
            .as_mut()
            .filter(|s| s.id == id)
            .ok_or(Error::Missing)?;
        f(session)
    }
    fn progress(&self, id: &str) -> Result<Progress> {
        self.access(id, |s| Ok(s.progress.clone()))
    }
    fn send(
        &self,
        id: &str,
        root: &std::path::Path,
        write: impl FnOnce(&mut BufWriter<File>) -> Result<()>,
    ) -> Result<usize> {
        let mut out = BufWriter::new(tempfile::tempfile_in(root)?);
        write(&mut out)?;
        let mut file = out.into_inner().map_err(|_| Error::File)?;
        let length = file.stream_position()? as usize;
        file.rewind()?;
        self.access(id, |s| {
            if s.uploaded > 0 || s.projected_size > 0 || s.packet.is_some() {
                return Err(Error::Conflict);
            }
            s.packet = Some(file);
            Ok(length)
        })
    }
    fn receive(&self, id: &str, exporting: bool) -> Result<(File, Option<File>)> {
        self.access(id, |s| {
            if s.exporting != exporting || s.uploaded == 0 {
                return Err(Error::Conflict);
            }
            let mut file = s.packet.take().ok_or(Error::Missing)?;
            file.rewind()?;
            Ok((file, s.projected.take()))
        })
    }
}
#[tauri::command]
pub fn begin_transfer(sessions: State<'_, Sessions>, session: String) -> Result<u64> {
    valid_id(&session)?;
    let mut slot = sessions.0.lock().map_err(|_| Error::Database)?;
    if let Some(old) = slot.take() {
        old.progress.cancel();
    }
    let progress = Progress::default();
    let limit = progress.limit;
    *slot = Some(Session {
        id: session,
        progress,
        packet: None,
        source: None,
        projected: None,
        projected_size: 0,
        projected_limit: 0,
        uploaded: 0,
        upload_limit: limit as usize,
        exporting: false,
        preview: None,
    });
    Ok(limit)
}
#[tauri::command]
pub fn end_transfer(
    sessions: State<'_, Sessions>,
    pending: State<'_, Pending>,
    session: String,
    accept: Option<String>,
) -> Result<()> {
    let mut slot = sessions.0.lock().map_err(|_| Error::Database)?;
    if slot.as_ref().is_some_and(|s| s.id == session) {
        let old = slot.take().ok_or(Error::Missing)?;
        drop(slot);
        old.progress.cancel();
        if let Some(stage) = old
            .preview
            .filter(|s| Some(&s.operation) == accept.as_ref())
        {
            *pending.0.lock().map_err(|_| Error::Database)? = Some(stage);
        }
    }
    Ok(())
}
#[tauri::command]
pub fn transfer_progress(sessions: State<'_, Sessions>, session: String) -> Result<u64> {
    Ok(sessions.progress(&session)?.bytes())
}
fn body_chunk(file: &mut File, offset: usize) -> Result<tauri::ipc::Response> {
    file.seek(SeekFrom::Start(offset as u64))?;
    let mut bytes = vec![0; CHUNK];
    let size = file.read(&mut bytes)?;
    if size == 0 {
        return Err(Error::Invalid);
    }
    bytes.truncate(size);
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub fn read_transfer(
    sessions: State<'_, Sessions>,
    pending: State<Pending>,
    session: String,
    offset: usize,
    body: Option<bool>,
    projected: Option<bool>,
    operation: Option<String>,
) -> Result<tauri::ipc::Response> {
    if body == Some(true) {
        if let Some(operation) = operation {
            sessions.progress(&session)?.check()?;
            let mut lock = pending.0.lock().map_err(|_| Error::Database)?;
            let stage = lock
                .as_mut()
                .filter(|s| s.operation == operation)
                .ok_or(Error::Missing)?;
            return body_chunk(&mut stage.bodies, offset);
        }
        return sessions.access(&session, |s| {
            if projected == Some(true) && s.exporting {
                let file = s.projected.as_mut().ok_or(Error::Missing)?;
                let response = body_chunk(file, offset)?;
                file.seek(SeekFrom::End(0))?;
                return Ok(response);
            }
            body_chunk(s.source.as_mut().ok_or(Error::Missing)?, offset)
        });
    }
    sessions.access(&session, |s| {
        let file = s.packet.as_mut().ok_or(Error::Missing)?;
        if file.stream_position()? != offset as u64 {
            return Err(Error::Conflict);
        }
        let mut chunk = vec![0; CHUNK];
        let n = file.read(&mut chunk)?;
        chunk.truncate(n);
        if file.stream_position()? == file.metadata()?.len() {
            s.packet = None;
        }
        Ok(tauri::ipc::Response::new(chunk))
    })
}
#[tauri::command]
pub fn write_transfer(
    state: State<AppState>,
    pending: State<Pending>,
    sessions: State<'_, Sessions>,
    session: String,
    offset: usize,
    chunk: String,
    body: Option<bool>,
) -> Result<usize> {
    let source_size = if offset == 0 {
        pending
            .0
            .lock()
            .map_err(|_| Error::Database)?
            .as_ref()
            .map(|stage| stage.bodies.metadata().map(|m| m.len() as usize))
            .transpose()?
    } else {
        None
    };
    let root = if offset == 0 {
        Some(state.store()?.root.clone())
    } else {
        None
    };
    sessions.access(&session, |s| {
        if chunk.is_empty() || chunk.len() > CHUNK {
            return Err(Error::TooLarge);
        }
        if body == Some(true) && s.uploaded > 0 {
            return Err(Error::Conflict);
        }
        if offset == 0 && !s.exporting {
            let size = source_size.ok_or(Error::Conflict)?;
            s.projected_limit = size.saturating_mul(64).saturating_add(s.upload_limit);
        }
        let (file, written, limit) = if body == Some(true) {
            (&mut s.projected, &mut s.projected_size, s.projected_limit)
        } else {
            (&mut s.packet, &mut s.uploaded, s.upload_limit)
        };
        if offset != *written {
            return Err(Error::Conflict);
        }
        if chunk.len() > limit.saturating_sub(*written) {
            return Err(Error::TooLarge);
        }
        if let Some(root) = root {
            if file.is_some() {
                return Err(Error::Conflict);
            }
            *file = Some(tempfile::tempfile_in(root)?);
        }
        file.as_mut()
            .ok_or(Error::Missing)?
            .write_all(chunk.as_bytes())?;
        *written += chunk.len();
        Ok(*written)
    })
}

#[derive(Default)]
pub(super) struct Pending(Mutex<Option<Stage>>);

pub(super) fn with_idle_storage<T>(
    sessions: &Sessions,
    pending: &Pending,
    work: impl FnOnce() -> Result<T>,
) -> Result<T> {
    let active = sessions.0.try_lock().map_err(|_| Error::Conflict)?;
    let staged = pending.0.try_lock().map_err(|_| Error::Conflict)?;
    if active.is_some() || staged.is_some() {
        return Err(Error::Conflict);
    }
    work()
}

#[tauri::command]
pub async fn prepare_notes(
    app: tauri::AppHandle,
    session: String,
    folder: bool,
    ticket: Option<String>,
) -> Result<Option<usize>> {
    let sessions = app.state::<Sessions>();
    let progress = sessions.progress(&session)?;
    let state = app.state::<AppState>();
    let paths = if let Some(ticket) = ticket {
        state
            .dropped_files
            .lock()
            .map_err(|_| Error::Database)?
            .remove(&ticket)
            .ok_or(Error::Missing)?
    } else if folder {
        let Some(path) = pick_backup_folder(&app)? else {
            return Ok(None);
        };
        vec![path]
    } else {
        let Some(paths) = app.dialog().file().blocking_pick_files() else {
            return Ok(None);
        };
        paths
            .into_iter()
            .map(|p| p.into_path().map_err(|_| Error::Invalid))
            .collect::<Result<_>>()?
    };
    let root = state.store()?.root.clone();
    let mut stage = Stage::prepare_with(&root, paths, progress)?;
    let preview = sessions.send(&session, &root, |out| stage.write_preview(out))?;
    sessions.access(&session, |s| {
        s.preview = Some(stage);
        Ok(())
    })?;
    Ok(Some(preview))
}

#[tauri::command]
pub async fn transfer_image(
    pending: State<'_, Pending>,
    state: State<'_, AppState>,
    operation: Option<String>,
    id: String,
    offset: u64,
    length: usize,
) -> Result<tauri::ipc::Response> {
    if length == 0 || length > CHUNK {
        return Err(Error::Invalid);
    }
    let Some(operation) = operation else {
        if length > 32 {
            return Err(Error::Invalid);
        }
        let store = state.store()?;
        let (asset, _) = store.attachment_metadata(&id)?;
        if asset.kind != "image" || offset >= asset.size {
            return Err(Error::Invalid);
        }
        let mut file = media::regular_file(&store.root.join("media").join(asset.filename))?;
        file.seek(std::io::SeekFrom::Start(offset))?;
        let mut bytes = vec![0; (asset.size - offset).min(length as u64) as usize];
        file.read_exact(&mut bytes)?;
        return Ok(tauri::ipc::Response::new(bytes));
    };
    let lock = pending.0.lock().map_err(|_| Error::Database)?;
    let stage = lock
        .as_ref()
        .filter(|s| s.operation == operation)
        .ok_or(Error::Missing)?;
    Ok(tauri::ipc::Response::new(stage.image(&id, offset, length)?))
}

#[tauri::command]
pub async fn discard_notes(pending: State<'_, Pending>, operation: String) -> Result<()> {
    let mut stage = pending.0.lock().map_err(|_| Error::Database)?;
    if stage.as_ref().is_some_and(|s| s.operation == operation) {
        *stage = None;
    }
    Ok(())
}

#[tauri::command]
pub async fn commit_notes(
    state: State<'_, AppState>,
    pending: State<'_, Pending>,
    sessions: State<'_, Sessions>,
    session: String,
) -> Result<i64> {
    let (input, bodies) = sessions.receive(&session, false)?;
    let mut stage = pending.0.lock().map_err(|_| Error::Database)?;
    // Serialize receipt probes with spool decoding as well as publication.
    let count = state.store()?.commit_file(stage.as_ref(), input, bodies)?;
    *stage = None;
    Ok(count)
}

#[tauri::command]
pub async fn import_result(state: State<'_, AppState>, operation: String) -> Result<Option<i64>> {
    state.store()?.import_result(&operation)
}

#[tauri::command]
pub async fn transfer_snapshot(
    state: State<'_, AppState>,
    sessions: State<'_, Sessions>,
    session: String,
    spaces: Vec<String>,
    days: Option<Vec<String>>,
) -> Result<usize> {
    let root = state.store()?.root.clone();
    let progress = sessions.progress(&session)?;
    let exporting = days.is_none();
    let mut bodies = if exporting {
        tempfile::tempfile_in(&root)?
    } else {
        sessions.access(&session, |s| {
            Ok(s.preview
                .as_ref()
                .ok_or(Error::Missing)?
                .bodies
                .try_clone()?)
        })?
    };
    let mut projection = 0;
    let length = sessions.send(&session, &root, |out| {
        projection = state
            .store()?
            .transfer_snapshot(spaces, days, &progress, out, &mut bodies)?;
        Ok(())
    })?;
    if exporting {
        sessions.access(&session, |s| {
            s.exporting = true;
            s.source = Some(bodies);
            // Each projected path can replace a short identifier. Bound the
            // disk spool by the actual source, independently of RAM.
            s.projected_limit = length
                .saturating_mul(16)
                .saturating_add(projection)
                .saturating_add(CHUNK);
            Ok(())
        })?;
    }
    Ok(length)
}

#[tauri::command]
pub async fn export_notes(app: tauri::AppHandle, session: String) -> Result<String> {
    let sessions = app.state::<Sessions>();
    let progress = sessions.progress(&session)?;
    let (packet, bodies) = sessions.receive(&session, true)?;
    let mut bodies = bodies.ok_or(Error::Missing)?;
    let body_bytes = bodies.metadata()?.len();
    let mut cursor = 0;
    let mut input = BufReader::new(packet);
    let limit = progress.limit;
    let mut record = || -> Result<Option<String>> {
        let mut line = String::new();
        let size = Read::by_ref(&mut input).take(limit).read_line(&mut line)?;
        if size == 0 {
            return Ok(None);
        }
        if !line.ends_with('\n') {
            return Err(Error::Invalid);
        }
        Ok(Some(line))
    };
    let (asset_count, document_count): (usize, usize) =
        serde_json::from_str(&record()?.ok_or(Error::Invalid)?).map_err(|_| Error::Invalid)?;
    let mut assets = Vec::new();
    let mut asset_budget = limit;
    for _ in 0..asset_count {
        progress.check()?;
        let line = record()?.ok_or(Error::Invalid)?;
        asset_budget = asset_budget
            .checked_sub(line.len() as u64 + 128)
            .ok_or(Error::TooLarge)?;
        assets.push(serde_json::from_str(&line).map_err(|_| Error::Invalid)?);
    }
    let documents = (0..document_count).map(|i| {
        let line = record()?.ok_or(Error::Invalid)?;
        if i + 1 == document_count && record()?.is_some() {
            return Err(Error::Invalid);
        }
        let (path, range): (String, Body) =
            serde_json::from_str(&line).map_err(|_| Error::Invalid)?;
        if range.offset != cursor {
            return Err(Error::Invalid);
        }
        cursor = cursor.checked_add(range.length).ok_or(Error::Invalid)?;
        if i + 1 == document_count && cursor != body_bytes {
            return Err(Error::Invalid);
        }
        Ok((path, range.load(&mut bodies, limit)?))
    });
    let downloads = app.path().download_dir().map_err(|_| Error::File)?;
    app.state::<AppState>()
        .store()?
        .write_package(&downloads, documents, assets, &progress)
}

#[tauri::command]
pub async fn save_pdf(app: tauri::AppHandle, title: String, bytes: String) -> Result<String> {
    use base64::Engine;
    if bytes.len() > 96 * 1024 * 1024 {
        return Err(Error::TooLarge);
    }
    let pdf = base64::engine::general_purpose::STANDARD
        .decode(bytes)
        .map_err(|_| Error::Invalid)?;
    if !pdf.starts_with(b"%PDF-") || !pdf.ends_with(b"%%EOF") {
        return Err(Error::Invalid);
    }
    let downloads = app.path().download_dir().map_err(|_| Error::File)?;
    let name = markdown_filename(&title, false);
    let root = app.state::<AppState>().store()?.root.clone();
    let (_marker, mut file) = store::transfer::temporary_export(&root, &downloads)?;
    file.write_all(&pdf)?;
    publish(
        file,
        &downloads,
        name.strip_suffix(".md").ok_or(Error::Invalid)?,
        "pdf",
    )
}
