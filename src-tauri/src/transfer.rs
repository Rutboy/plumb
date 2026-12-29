use super::*;
use crate::store::transfer::{publish, Package, Stage};
use std::io::Write;

#[derive(Default)]
pub(super) struct Pending(Mutex<Option<Stage>>);

#[tauri::command]
pub async fn prepare_notes(
    app: tauri::AppHandle,
    folder: bool,
    ticket: Option<String>,
) -> Result<Option<Value>> {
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
    let stage = Stage::prepare(&root, paths)?;
    let preview = stage.preview();
    *app.state::<Pending>()
        .0
        .lock()
        .map_err(|_| Error::Database)? = Some(stage);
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
    payload: Value,
) -> Result<i64> {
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
    spaces: Vec<String>,
    days: Option<Vec<String>>,
) -> Result<Value> {
    state.store()?.transfer_snapshot(spaces, days)
}

#[tauri::command]
pub async fn export_notes(app: tauri::AppHandle, package: Package) -> Result<String> {
    let downloads = app.path().download_dir().map_err(|_| Error::File)?;
    app.state::<AppState>()
        .store()?
        .export_package(&downloads, package)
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
