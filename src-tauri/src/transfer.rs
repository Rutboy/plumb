use super::*;
use crate::store::transfer::{publish, Package, Progress, Stage};
use std::io::Write;
use store::valid_id;

const CHUNK: usize = 1024 * 1024;
const MAX_PACKET: usize = 192 * CHUNK;

// The transfer dialog owns one cancellable operation at a time. Never let
// an old command take a newer operation's bytes or progress handle.
struct Session {
    id: String,
    progress: Progress,
    packet: Vec<u8>,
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
    fn send(&self, id: &str, value: Value) -> Result<usize> {
        let bytes = serde_json::to_vec(&value).map_err(|_| Error::Invalid)?;
        if bytes.len() > MAX_PACKET {
            return Err(Error::TooLarge);
        }
        self.access(id, |s| {
            s.packet = bytes;
            Ok(s.packet.len())
        })
    }
    fn receive<T: serde::de::DeserializeOwned>(&self, id: &str) -> Result<T> {
        let bytes = self.access(id, |s| Ok(std::mem::take(&mut s.packet)))?;
        serde_json::from_slice(&bytes).map_err(|_| Error::Invalid)
    }
}
#[tauri::command]
pub fn begin_transfer(sessions: State<'_, Sessions>, session: String) -> Result<()> {
    valid_id(&session)?;
    let mut slot = sessions.0.lock().map_err(|_| Error::Database)?;
    if let Some(old) = slot.take() {
        old.progress.cancel();
    }
    *slot = Some(Session {
        id: session,
        progress: Progress::default(),
        packet: Vec::new(),
        preview: None,
    });
    Ok(())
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
#[tauri::command]
pub fn read_transfer(
    sessions: State<'_, Sessions>,
    session: String,
    offset: usize,
) -> Result<tauri::ipc::Response> {
    sessions.access(&session, |s| {
        let rest = s.packet.get(offset..).ok_or(Error::Invalid)?;
        let n = rest.len().min(CHUNK);
        let chunk = rest[..n].to_vec();
        if n == rest.len() {
            s.packet = Vec::new();
        }
        Ok(tauri::ipc::Response::new(chunk))
    })
}
#[tauri::command]
pub fn write_transfer(
    sessions: State<'_, Sessions>,
    session: String,
    offset: usize,
    chunk: String,
) -> Result<usize> {
    sessions.access(&session, |s| {
        if chunk.len() > CHUNK || s.packet.len() + chunk.len() > MAX_PACKET {
            return Err(Error::TooLarge);
        }
        if offset != s.packet.len() {
            return Err(Error::Conflict);
        }
        s.packet.extend_from_slice(chunk.as_bytes());
        Ok(s.packet.len())
    })
}

#[derive(Default)]
pub(super) struct Pending(Mutex<Option<Stage>>);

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
    let preview = sessions.send(&session, stage.preview())?;
    sessions.access(&session, |s| {
        s.preview = Some(stage);
        Ok(())
    })?;
    Ok(Some(preview))
}

#[tauri::command]
pub async fn transfer_image(
    pending: State<'_, Pending>,
    operation: String,
    id: String,
) -> Result<tauri::ipc::Response> {
    let lock = pending.0.lock().map_err(|_| Error::Database)?;
    let stage = lock
        .as_ref()
        .filter(|s| s.operation == operation)
        .ok_or(Error::Missing)?;
    Ok(tauri::ipc::Response::new(stage.image(&id)?))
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
    let payload: Value = sessions.receive(&session)?;
    let mut stage = pending.0.lock().map_err(|_| Error::Database)?;
    let current = stage
        .as_ref()
        .is_some_and(|s| payload["operation"] == s.operation);
    let count = state.store()?.commit_transfer(stage.as_ref(), payload)?;
    if current {
        *stage = None;
    }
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
    let snapshot = state.store()?.transfer_snapshot(spaces, days)?;
    sessions.send(&session, snapshot)
}

#[tauri::command]
pub async fn export_notes(app: tauri::AppHandle, session: String) -> Result<String> {
    let sessions = app.state::<Sessions>();
    let progress = sessions.progress(&session)?;
    let package: Package = sessions.receive(&session)?;
    let downloads = app.path().download_dir().map_err(|_| Error::File)?;
    app.state::<AppState>()
        .store()?
        .export_package(&downloads, package, &progress)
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
