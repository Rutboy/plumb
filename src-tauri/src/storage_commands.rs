use super::*;
use crate::store::storage::{Outcome, Report};
use tauri_plugin_dialog::{MessageDialogButtons, MessageDialogKind, MessageDialogResult};

static CLEANUP_PROMPT: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn with_idle_storage<T>(app: &tauri::AppHandle, work: impl FnOnce() -> Result<T>) -> Result<T> {
    let recordings = app.state::<recording::Recordings>();
    let recording = recordings.slot()?;
    let imports = app.state::<AudioImports>();
    let imports = imports.0.try_lock().map_err(|_| Error::Conflict)?;
    if recording.is_some() || imports.active.is_some() || imports.waiting.is_some() {
        return Err(Error::Conflict);
    }
    transfer::with_idle_storage(
        &app.state::<transfer::Sessions>(),
        &app.state::<transfer::Pending>(),
        work,
    )
}

#[tauri::command]
pub(super) async fn storage_report(app: tauri::AppHandle) -> Result<Report> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let inspection = {
            let mut store = state.store()?;
            let root = store.root.clone();
            store.storage.inspect(&root)
        };
        let report = inspection.read()?;
        let busy =
            CLEANUP_PROMPT.try_lock().is_err() || with_idle_storage(&app, || Ok(())).is_err();
        let report = state.store()?.storage.report(report, busy);
        Ok(report)
    })
    .await
    .map_err(|_| Error::Database)?
}

#[tauri::command]
pub(super) async fn cleanup_storage(
    app: tauri::AppHandle,
    token: String,
) -> Result<Option<Outcome>> {
    tauri::async_runtime::spawn_blocking(move || {
        let _prompt = CLEANUP_PROMPT.try_lock().map_err(|_| Error::Conflict)?;
        let state = app.state::<AppState>();
        let (plan, russian) = with_idle_storage(&app, || {
            let mut store = state.store()?;
            let plan = store.storage.take(&token)?;
            let russian: bool = store.db.query_row(
                "SELECT coalesce(language='ru',0) FROM settings WHERE id=1",
                [],
                |row| row.get(0),
            )?;
            Ok((plan, russian))
        })?;
        let window = app.get_webview_window("main").ok_or(Error::Conflict)?;
        let (count, bytes) = plan.size();
        let (title, keep, remove, cancel, message) = if russian {
            (
                "Очистка хранилища Plumb", "Сохранить файлы", "Удалить файлы", "Отмена",
                format!("После повторной проверки будет удалено до {count} файлов ({bytes} байт).\n\nУдаление необратимо. Продолжить?"),
            )
        } else {
            (
                "Clean up Plumb storage", "Keep files", "Remove files", "Cancel",
                format!("Plumb will verify and permanently remove up to {count} unused {} ({bytes} bytes).\n\nContinue?", if count == 1 { "file" } else { "files" }),
            )
        };
        let selection = app.dialog().message(message)
            .title(title)
            .kind(MessageDialogKind::Warning)
            .parent(&window)
            .buttons(MessageDialogButtons::YesNoCancelCustom(keep.into(), remove.into(), cancel.into()))
            .blocking_show_with_result();
        if selection != MessageDialogResult::Custom(remove.into()) {
            return Ok(None);
        }
        with_idle_storage(&app, || Ok(Some(state.store()?.reclaim(plan)?)))
    })
    .await
    .map_err(|_| Error::File)?
}
