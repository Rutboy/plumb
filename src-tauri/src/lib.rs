mod ai;
mod audio_media;
#[cfg(windows)]
mod file_drop;
mod media;
#[cfg(windows)]
mod microphone;
mod model;
mod recording;
mod storage_commands;
mod store;
mod subscriptions;
#[cfg(test)]
mod tests;
mod transfer;

use model::{Attachment, Error, HistoryRequest, Mutation, Result};
use serde_json::Value;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, MutexGuard, OnceLock,
};
use std::{collections::HashMap, path::PathBuf};
use store::Store;
use tauri::{Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

#[cfg(windows)]
fn is_local_origin(uri: &str, development: bool) -> bool {
    let Ok(url) = tauri::Url::parse(uri) else {
        return false;
    };
    if url.scheme() != "http" || !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    matches!(
        (url.host_str(), url.port()),
        (Some("tauri.localhost"), None)
    ) || (development && url.host_str() == Some("127.0.0.1") && url.port() == Some(1420))
}

struct AppState {
    store: OnceLock<Mutex<Store>>,
    audio: OnceLock<std::sync::mpsc::SyncSender<()>>,
    close_guard: AtomicBool,
    calendar_routes: subscriptions::accounts::Routes,
    dropped_files: Mutex<HashMap<String, Vec<PathBuf>>>,
}

#[derive(Clone, serde::Serialize)]
struct FileDrop {
    ticket: String,
    x: f64,
    y: f64,
}

impl AppState {
    fn store(&self) -> Result<MutexGuard<'_, Store>> {
        self.store
            .get()
            .ok_or(Error::Database)?
            .lock()
            .map_err(|_| Error::Database)
    }

    fn record_file_drop(
        &self,
        label: &str,
        event: &tauri::WindowEvent,
        scale: f64,
    ) -> Option<FileDrop> {
        let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop {
            paths, position, ..
        }) = event
        else {
            return None;
        };
        self.issue_drop(label, paths.clone(), position.x * scale, position.y * scale)
    }

    fn issue_drop(&self, label: &str, paths: Vec<PathBuf>, x: f64, y: f64) -> Option<FileDrop> {
        if label != "main" || paths.is_empty() {
            return None;
        }
        let ticket = uuid::Uuid::new_v4().to_string();
        let mut pending = self.dropped_files.lock().ok()?;
        if pending.len() >= 32 {
            pending.clear();
        }
        pending.insert(ticket.clone(), paths);
        Some(FileDrop { ticket, x, y })
    }

    fn calendar_drop(&self, ticket: &str) -> Result<(String, String)> {
        let paths = self
            .dropped_files
            .lock()
            .map_err(|_| Error::Database)?
            .remove(ticket)
            .ok_or(Error::Missing)?;
        let [path] = paths.as_slice() else {
            return Err(Error::Invalid);
        };
        if !path
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case("ics"))
        {
            return Err(Error::Invalid);
        }
        Ok((calendar_filename(path)?, media::read_ics(path)?))
    }

    fn take_file_drop(&self, ticket: &str) -> Result<Vec<PathBuf>> {
        self.dropped_files
            .lock()
            .map_err(|_| Error::Database)?
            .remove(ticket)
            .ok_or(Error::Missing)
    }

    fn take_audio_drop(&self, ticket: &str) -> Result<PathBuf> {
        let paths = self.take_file_drop(ticket)?;
        let [path] = paths.as_slice() else {
            return Err(Error::Invalid);
        };
        Ok(path.clone())
    }

    #[cfg(test)]
    fn import_file_drop(&self, ticket: &str, audio_only: bool) -> Result<Vec<Attachment>> {
        if audio_only {
            let path = self.take_audio_drop(ticket)?;
            let store = self.store()?;
            let audio = Store::prepare_audio(&path, &store.root, || true)?;
            return Ok(vec![store.publish_audio(audio, || true)?]);
        }
        let paths = self.take_file_drop(ticket)?;
        self.store()?.import_files(&paths)
    }
}

#[derive(Default)]
struct AudioImports(Mutex<AudioImportSlots>, tokio::sync::Notify);

type AudioImportSlot = (uuid::Uuid, std::sync::Arc<AtomicBool>);

#[derive(Default)]
struct AudioImportSlots {
    active: Option<AudioImportSlot>,
    waiting: Option<AudioImportSlot>,
}

struct AudioImport<'a> {
    imports: &'a AudioImports,
    stop: std::sync::Arc<AtomicBool>,
}

impl AudioImports {
    async fn begin(&self, id: Option<uuid::Uuid>) -> Result<AudioImport<'_>> {
        let id = id.unwrap_or_else(uuid::Uuid::new_v4);
        let lease = AudioImport {
            imports: self,
            stop: std::sync::Arc::new(AtomicBool::new(false)),
        };
        {
            let mut slots = self.0.lock().map_err(|_| Error::Database)?;
            if slots.waiting.is_some() {
                return Err(Error::Conflict);
            }
            if let Some((current, stop)) = &slots.active {
                if *current == id || !stop.load(Ordering::SeqCst) {
                    return Err(Error::Conflict);
                }
            } else {
                slots.active = Some((id, lease.stop.clone()));
                return Ok(lease);
            }
            slots.waiting = Some((id, lease.stop.clone()));
        }
        // A cancelled import may still hold its lease while terminating native
        // processing and removing the staging file. Admit one retry after it
        // releases the lease, and make the queued retry cancellable by its ID.
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(2);
        loop {
            {
                let mut slots = self.0.lock().map_err(|_| Error::Database)?;
                if lease.stop.load(Ordering::SeqCst) {
                    return Err(Error::AudioCancelled);
                }
                if slots.active.is_none() {
                    slots.active = slots.waiting.take();
                    return Ok(lease);
                }
            }
            tokio::time::timeout_at(deadline, self.1.notified())
                .await
                .map_err(|_| Error::Conflict)?;
        }
    }

    fn cancel(&self, id: Option<uuid::Uuid>) {
        if let Ok(slots) = self.0.lock() {
            for (current, stop) in slots.active.iter().chain(&slots.waiting) {
                if id.is_none_or(|id| id == *current) {
                    stop.store(true, Ordering::SeqCst);
                }
            }
            self.1.notify_one();
        }
    }
}

impl Drop for AudioImport<'_> {
    fn drop(&mut self) {
        if let Ok(mut slots) = self.imports.0.lock() {
            let belongs_to_lease =
                |(_, stop): &AudioImportSlot| std::sync::Arc::ptr_eq(stop, &self.stop);
            if slots.active.as_ref().is_some_and(belongs_to_lease) {
                slots.active = None;
                self.imports.1.notify_one();
            }
            if slots.waiting.as_ref().is_some_and(belongs_to_lease) {
                slots.waiting = None;
            }
        }
    }
}

#[tauri::command]
fn cancel_audio_import(imports: State<'_, AudioImports>, operation: uuid::Uuid) {
    imports.cancel(Some(operation));
}

async fn import_selected_audio(
    app: tauri::AppHandle,
    path: PathBuf,
    operation: &AudioImport<'_>,
) -> Result<Vec<Attachment>> {
    let stop = operation.stop.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let root = state.store()?.root.clone();
        let active = || !stop.load(Ordering::SeqCst);
        let output = Store::prepare_audio(&path, &root, active)?;
        let attachment = state.store()?.publish_audio(output, active)?;
        Ok(vec![attachment])
    })
    .await
    .map_err(|_| Error::File)?
}

#[tauri::command]
fn bootstrap(app: tauri::AppHandle, state: State<AppState>, language: String) -> Result<Value> {
    // Surface open/migration failures through the existing bilingual Retry
    // screen. Never replace an unreadable library or panic during setup.
    if state.store.get().is_none() {
        let root = app.path().app_data_dir().map_err(|_| Error::File)?;
        let store = Store::open(root)?;
        if let Ok(downloads) = app.path().download_dir() {
            let _ = store::transfer::recover_exports(&store.root, &downloads);
        }
        if state.store.set(Mutex::new(store)).is_ok() {
            ai::jobs::wake(&app);
            subscriptions::start(app.clone());
        }
    }
    state.store()?.bootstrap(&language)
}

#[tauri::command]
async fn snapshot(
    state: State<'_, AppState>,
    workspace: String,
    wiki_rename: Option<bool>,
    known: Option<String>,
) -> Result<Value> {
    let store = state.store()?;
    let mut snapshot = if wiki_rename == Some(true) {
        let mut value = store.wiki_rename_snapshot(&workspace)?;
        let token = value["wikiRenameToken"].as_str().ok_or(Error::Database)?;
        value["snapshotToken"] = Value::String(format!("{workspace}:{token}"));
        value
    } else if let Some(token) = known {
        store.snapshot_since(&workspace, &token)?
    } else {
        return store.snapshot(&workspace);
    };
    if let Some(notes) = snapshot.get_mut("notes").and_then(Value::as_array_mut) {
        let size = notes
            .iter()
            .filter_map(|n| n["markdown"].as_str())
            .map(str::len)
            .sum::<usize>();
        if size > 8 * 1024 * 1024 {
            let lengths = notes
                .iter_mut()
                .map(|n| n["markdown"].take().as_str().map_or(0, str::len))
                .collect::<Vec<_>>();
            snapshot["bodyLengths"] = serde_json::json!(lengths);
        }
    }
    Ok(snapshot)
}

#[tauri::command]
async fn snapshot_text(
    state: State<'_, AppState>,
    workspace: String,
    token: String,
    ranges: Vec<(String, usize, usize)>,
) -> Result<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(
        state.store()?.snapshot_text(&workspace, &token, ranges)?,
    ))
}

#[tauri::command]
fn search(state: State<AppState>, workspace: String, query: String) -> Result<Value> {
    state.store()?.search(&workspace, &query)
}

#[tauri::command]
fn history(
    state: State<AppState>,
    workspace: String,
    id: String,
    request: Option<HistoryRequest>,
) -> Result<Value> {
    let store = state.store()?;
    match request {
        Some(HistoryRequest::Page { before }) => store.history_page(&workspace, &id, before),
        Some(HistoryRequest::Snapshot { revision }) => {
            store.history_snapshot(&workspace, &id, revision)
        }
        None => store.history(&workspace, &id),
    }
}

#[tauri::command]
fn mutate(
    state: State<AppState>,
    workspace: String,
    mutation: Mutation,
    summary: Option<String>,
) -> Result<Value> {
    // Historical Store fixtures can still exercise flattened imports. The
    // renderer must use staged files, even for an existing destination.
    if matches!(
        mutation,
        Mutation::ImportEvents { .. } | Mutation::ImportCalendar { .. }
    ) {
        return Err(Error::Invalid);
    }
    let mut store = state.store()?;
    match summary {
        Some(run) => store.save_summary(&workspace, mutation, &run),
        None => store.mutate(&workspace, mutation),
    }
}

#[tauri::command]
async fn pick_attachments(
    app: tauri::AppHandle,
    kind: Option<String>,
    operation: Option<uuid::Uuid>,
) -> Result<Vec<Attachment>> {
    let state = app.state::<AppState>();
    let russian: bool = state.store()?.db.query_row(
        "SELECT coalesce(language = 'ru', 0) FROM settings WHERE id=1",
        [],
        |row| row.get(0),
    )?;
    let mut dialog = app.dialog().file();
    dialog = match kind.as_deref() {
        Some("image") => dialog.add_filter(
            if russian {
                "Изображения"
            } else {
                "Images"
            },
            &["png", "jpg", "jpeg", "gif", "webp", "bmp", "avif"],
        ),
        _ => dialog,
    };
    if kind.as_deref() == Some("audio") {
        let imports = app.state::<AudioImports>();
        let lease = imports.begin(operation).await?;
        let picked = dialog
            .add_filter(
                if russian {
                    "Аудио и видео"
                } else {
                    "Audio and video"
                },
                &[
                    "mp3", "m4a", "aac", "wav", "ogg", "oga", "opus", "webm", "flac", "mp4", "mov",
                    "mkv", "avi",
                ],
            )
            .blocking_pick_file();
        let Some(path) = picked else {
            return Ok(Vec::new());
        };
        return import_selected_audio(
            app.clone(),
            path.into_path().map_err(|_| Error::Invalid)?,
            &lease,
        )
        .await;
    }
    let Some(paths) = dialog.blocking_pick_files() else {
        return Ok(Vec::new());
    };
    let paths = paths
        .into_iter()
        .map(|path| path.into_path().map_err(|_| Error::Invalid))
        .collect::<Result<Vec<_>>>()?;
    let store = state.store()?;
    store.import_files(&paths)
}

#[tauri::command]
async fn import_drop(
    app: tauri::AppHandle,
    ticket: String,
    audio_only: Option<bool>,
    operation: Option<uuid::Uuid>,
) -> Result<Vec<Attachment>> {
    let state = app.state::<AppState>();
    if audio_only == Some(true) {
        let imports = app.state::<AudioImports>();
        let lease = imports.begin(operation).await?;
        let path = state.take_audio_drop(&ticket)?;
        return import_selected_audio(app.clone(), path, &lease).await;
    }
    let paths = state.take_file_drop(&ticket)?;
    let store = state.store()?;
    store.import_files(&paths)
}

fn calendar_filename(path: &std::path::Path) -> Result<String> {
    let name = path
        .file_name()
        .ok_or(Error::Invalid)?
        .to_string_lossy()
        .to_string();
    if !name.to_ascii_lowercase().ends_with(".ics") {
        return Err(Error::Invalid);
    }
    Ok(name)
}

#[tauri::command]
async fn read_calendar(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
    ticket: Option<String>,
    workspace: String,
    id: String,
    zone: String,
) -> Result<Value> {
    let (filename, body) = if let Some(ticket) = ticket {
        state.calendar_drop(&ticket)?
    } else {
        let Some(file) = app
            .dialog()
            .file()
            .add_filter("iCalendar", &["ics"])
            .blocking_pick_file()
        else {
            return Ok(Value::Null);
        };
        let path = file.into_path().map_err(|_| Error::Invalid)?;
        (calendar_filename(&path)?, media::read_ics(&path)?)
    };
    store::ics::request(
        &mut state.store()?.db,
        &workspace,
        store::ics::Request::Stage {
            id,
            filename,
            body,
            zone,
        },
    )
}

#[tauri::command]
async fn calendar_accounts(
    state: State<'_, AppState>,
    app: tauri::AppHandle,
    workspace: String,
    request: subscriptions::accounts::Request,
) -> Result<Value> {
    subscriptions::accounts::command(&state, &app, &workspace, request).await
}

#[tauri::command]
async fn calendar_import(
    state: State<'_, AppState>,
    workspace: String,
    request: store::ics::Request,
) -> Result<Value> {
    use store::ics;
    match &request {
        ics::Request::Subscribe {
            id,
            url,
            zone,
            target,
        } => {
            return subscriptions::stage(&state, &workspace, id, url, zone, target.as_deref()).await
        }
        ics::Request::Prepare { id } | ics::Request::Publish { id }
            if ics::status(&state.store()?.db, &workspace, Some(id))?["subscription"] == true =>
        {
            return subscriptions::advance(
                &state,
                &workspace,
                id,
                matches!(request, ics::Request::Publish { .. }),
            )
            .await;
        }
        _ => (),
    }
    static PARSER: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
    if let ics::Request::Range {
        from,
        to,
        zone,
        after,
    } = request
    {
        let _guard = PARSER.acquire().await.map_err(|_| Error::Invalid)?;
        let page = ics::read_page(
            &state.store()?.db,
            &workspace,
            &from,
            &to,
            &zone,
            after.as_deref(),
            false,
        )?;
        let projected =
            tauri::async_runtime::spawn_blocking(move || page.project(&from, &to, &zone))
                .await
                .map_err(|_| Error::Invalid)??;
        return ics::commit_page(&mut state.store()?.db, &workspace, projected);
    }
    if let ics::Request::Prepare { id } = &request {
        let _guard = PARSER.acquire().await.map_err(|_| Error::Invalid)?;
        let input = ics::input(&state.store()?.db, &workspace, id)?;
        if let Some((body, zone, fingerprint)) = input {
            let prepared = tauri::async_runtime::spawn_blocking(move || ics::prepare(&body, &zone))
                .await
                .map_err(|_| Error::Invalid)?;
            return ics::finish(&state.store()?.db, &workspace, id, &fingerprint, prepared);
        }
        return ics::status(&state.store()?.db, &workspace, Some(id));
    }
    ics::request(&mut state.store()?.db, &workspace, request)
}

#[tauri::command]
fn paste_attachment(
    state: State<AppState>,
    request: tauri::ipc::Request<'_>,
) -> Result<Attachment> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(Error::Invalid);
    };
    let length = bytes.get(..4).ok_or(Error::Invalid)?;
    let length = u32::from_le_bytes(length.try_into().map_err(|_| Error::Invalid)?) as usize;
    if length > 4096 || length > bytes.len() - 4 {
        return Err(Error::Invalid);
    }
    let name = std::str::from_utf8(&bytes[4..4 + length]).map_err(|_| Error::Invalid)?;
    state.store()?.import_bytes(name, &bytes[4 + length..])
}

#[tauri::command]
fn begin_recording(
    state: State<'_, AppState>,
    recordings: State<'_, recording::Recordings>,
    extension: String,
) -> Result<String> {
    let root = state.store()?.root.clone();
    Ok(recordings.begin(&root, extension)?.to_string())
}

#[tauri::command(async)]
fn append_recording(
    recordings: State<'_, recording::Recordings>,
    request: tauri::ipc::Request<'_>,
) -> Result<()> {
    let tauri::ipc::InvokeBody::Raw(frame) = request.body() else {
        return Err(Error::Invalid);
    };
    recordings.append(frame)
}

#[tauri::command]
async fn save_recording(app: tauri::AppHandle, id: uuid::Uuid) -> Result<Attachment> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        let recordings = app.state::<recording::Recordings>();
        let mut slot = recordings.slot()?;
        let root = state.store()?.root.clone();
        recording::current(&mut slot, id)?.save(&root, |prepared| {
            state.store()?.publish_audio(prepared, || true)
        })
    })
    .await
    .map_err(|_| Error::File)?
}

#[tauri::command]
async fn download_recording(app: tauri::AppHandle, id: uuid::Uuid) -> Result<bool> {
    tauri::async_runtime::spawn_blocking(move || {
        let recordings = app.state::<recording::Recordings>();
        let mut slot = recordings.slot()?;
        let draft = recording::current(&mut slot, id)?;
        let Some(path) = app
            .dialog()
            .file()
            .set_file_name(recording::DOWNLOAD_NAME)
            .blocking_save_file()
        else {
            return Ok(false);
        };
        let path = path.into_path().map_err(|_| Error::Invalid)?;
        let target = app.state::<AppState>().store()?.export_target(&path)?;
        draft.download(&target)?;
        Ok(true)
    })
    .await
    .map_err(|_| Error::File)?
}

#[tauri::command]
fn discard_recording(recordings: State<'_, recording::Recordings>, id: uuid::Uuid) -> Result<()> {
    recordings.discard(id)
}

#[tauri::command]
fn attachment_src(state: State<AppState>, id: String) -> Result<Attachment> {
    state.store()?.attachment(&id)
}

#[tauri::command]
fn media_root(state: State<AppState>) -> Result<String> {
    let store = state.store()?;
    Ok(store.root.join("media").to_string_lossy().into_owned())
}

#[tauri::command]
async fn save_attachment(app: tauri::AppHandle, id: String) -> Result<bool> {
    let state = app.state::<AppState>();
    let attachment = state.store()?.attachment(&id)?;
    let Some(path) = app
        .dialog()
        .file()
        .set_file_name(attachment.name)
        .blocking_save_file()
    else {
        return Ok(false);
    };
    state
        .store()?
        .export_file(&id, &path.into_path().map_err(|_| Error::Invalid)?)?;
    Ok(true)
}

fn markdown_filename(title: &str, russian: bool) -> String {
    let title: String = title
        .chars()
        .map(|ch| {
            if ch.is_control() || "<>:\"/\\|?*".contains(ch) {
                ' '
            } else {
                ch
            }
        })
        .collect();
    let mut name = title.split_whitespace().collect::<Vec<_>>().join(" ");
    name.truncate(name.trim_end_matches([' ', '.']).len());
    let stem = name
        .split('.')
        .next()
        .unwrap_or_default()
        .to_ascii_uppercase();
    if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || matches!(
            stem.as_bytes(),
            [b'C', b'O', b'M', b'1'..=b'9'] | [b'L', b'P', b'T', b'1'..=b'9']
        )
    {
        name.insert(0, '_');
    }
    let name: String = name.chars().take(120).collect();
    let name = match name.trim_end_matches([' ', '.']) {
        "" if russian => "Без названия",
        "" => "Untitled",
        value => value,
    };
    format!("{name}.md")
}

#[tauri::command]
async fn save_note_markdown(
    app: tauri::AppHandle,
    workspace: String,
    id: String,
) -> Result<String> {
    let state = app.state::<AppState>();
    let (title, markdown, russian) = state.store()?.note_export(&workspace, &id)?;
    let downloads = app.path().download_dir().map_err(|_| Error::File)?;
    let path = state.store()?.write_note_download(
        &downloads,
        &markdown_filename(&title, russian),
        markdown.as_bytes(),
    )?;
    path.file_name()
        .and_then(|name| name.to_str())
        .map(str::to_owned)
        .ok_or(Error::Invalid)
}

#[tauri::command]
fn open_external(app: tauri::AppHandle, url: String) -> Result<()> {
    let parsed = tauri::Url::parse(&url).map_err(|_| Error::Invalid)?;
    if !matches!(parsed.scheme(), "https" | "http") || parsed.host_str().is_none() {
        return Err(Error::Invalid);
    }
    app.opener()
        .open_url(parsed.as_str(), None::<&str>)
        .map_err(|_| Error::File)
}

#[cfg(desktop)]
fn pick_backup_folder(app: &tauri::AppHandle) -> Result<Option<PathBuf>> {
    app.dialog()
        .file()
        .blocking_pick_folder()
        .map(|path| path.into_path().map_err(|_| Error::Invalid))
        .transpose()
}

#[cfg(mobile)]
fn pick_backup_folder(_app: &tauri::AppHandle) -> Result<Option<PathBuf>> {
    Err(Error::Backup)
}

#[tauri::command]
async fn create_backup(app: tauri::AppHandle) -> Result<Option<String>> {
    let Some(parent) = pick_backup_folder(&app)? else {
        return Ok(None);
    };
    let path = app.state::<AppState>().store()?.backup(&parent)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
async fn restore_backup(app: tauri::AppHandle) -> Result<bool> {
    let Some(path) = pick_backup_folder(&app)? else {
        return Ok(false);
    };
    app.state::<AppState>().store()?.restore(&path)?;
    Ok(true)
}

#[tauri::command]
fn arm_close(app: tauri::AppHandle, state: State<AppState>, armed: bool) {
    state.close_guard.store(armed, Ordering::SeqCst);
    if !armed {
        app.exit(0);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let context = tauri::generate_context!();
    // On Windows Tauri replaces WebView2's OLE target, swallowing HTML5
    // drags. Leave WKWebView and its native Finder drops unchanged.
    #[cfg(windows)]
    let context = {
        let mut context = context;
        for window in &mut context.config_mut().app.windows {
            if window.label == "main" {
                window.drag_drop_enabled = false;
            }
        }
        context
    };
    let builder = tauri::Builder::default();
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        if let Some(window) = app.get_webview_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }));

    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(
            tauri::plugin::Builder::<_, ()>::new("local-navigation")
                .on_navigation(|_, url| {
                    (url.scheme() == "tauri" && url.host_str() == Some("localhost"))
                        || url.as_str() == "about:blank"
                        || (url.scheme() == "http"
                            && (url.host_str() == Some("tauri.localhost")
                                || (cfg!(debug_assertions)
                                    && url.host_str() == Some("127.0.0.1")
                                    && url.port() == Some(1420))))
                })
                .build(),
        )
        .setup(|app| {
            app.manage(ai::Service::with_resources(
                &app.path().app_data_dir()?,
                &app.path().app_local_data_dir()?,
            ));
            app.manage(transfer::Pending::default());
            app.manage(transfer::Sessions::default());
            app.manage(AudioImports::default());
            app.manage(recording::Recordings::default());
            app.manage(AppState {
                store: OnceLock::new(),
                audio: OnceLock::new(),
                close_guard: AtomicBool::new(false),
                calendar_routes: Default::default(),
                dropped_files: Mutex::new(HashMap::new()),
            });
            #[cfg(windows)]
            if let Some(window) = app.get_webview_window("main") {
                file_drop::install(window.clone())?;
                microphone::install(window)?;
            }
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::CloseRequested { api, .. } => {
                window.state::<AudioImports>().cancel(None);
                if window
                    .state::<AppState>()
                    .close_guard
                    .load(Ordering::SeqCst)
                {
                    api.prevent_close();
                    let _ = window.emit("plumb-close-request", ());
                }
            }
            tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { .. }) => {
                let state = window.state::<AppState>();
                // WKWebView supplies AppKit points.
                let scale = if cfg!(target_os = "macos") {
                    window.scale_factor().unwrap_or(1.0)
                } else {
                    1.0
                };
                if let Some(drop) = state.record_file_drop(window.label(), event, scale) {
                    let _ = window.emit("plumb-file-drop", drop);
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            ai::chat::chat,
            ai::jobs::audio_recovery,
            ai::jobs::audio_job,
            ai::speech::ai_speech,
            ai::speech::speech_settings,
            ai::speech::speech_configure,
            ai::speech::speech_model,
            ai::chat::speech_file,
            ai::ai_prepare,
            ai::ai_settings,
            ai::ai_configure,
            ai::ai_editor_text,
            ai::ai_cancel,
            bootstrap,
            snapshot,
            snapshot_text,
            search,
            history,
            mutate,
            storage_commands::storage_report,
            storage_commands::cleanup_storage,
            pick_attachments,
            import_drop,
            cancel_audio_import,
            read_calendar,
            calendar_import,
            calendar_accounts,
            paste_attachment,
            begin_recording,
            append_recording,
            save_recording,
            download_recording,
            discard_recording,
            save_attachment,
            save_note_markdown,
            transfer::begin_transfer,
            transfer::end_transfer,
            transfer::transfer_progress,
            transfer::read_transfer,
            transfer::write_transfer,
            transfer::prepare_notes,
            transfer::transfer_image,
            transfer::discard_notes,
            transfer::commit_notes,
            transfer::import_result,
            transfer::transfer_snapshot,
            transfer::export_notes,
            transfer::save_pdf,
            attachment_src,
            media_root,
            open_external,
            create_backup,
            restore_backup,
            arm_close
        ])
        .build(context)
        .expect("Plumb could not start")
        .run(|app, event| {
            if let tauri::RunEvent::ExitRequested { api, .. } = event {
                app.state::<AudioImports>().cancel(None);
                if app.state::<AppState>().close_guard.load(Ordering::SeqCst) {
                    if let Some(window) = app.get_webview_window("main") {
                        api.prevent_exit();
                        let _ = window.emit("plumb-close-request", ());
                    }
                }
            }
        });
}
