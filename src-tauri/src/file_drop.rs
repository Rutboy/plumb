//! Keep Explorer drops on the same single-use ticket path as Finder. Only
//! WebView2 can supply ICoreWebView2File objects. Never read a path from JSON.
use crate::{is_local_origin, AppState};
use std::path::PathBuf;
use tauri::{Emitter, Manager, WebviewWindow};
use webview2_com::{
    take_pwstr, Microsoft::Web::WebView2::Win32::*, WebMessageReceivedEventHandler,
};
use windows_core::Interface;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct DropPoint {
    x: f64,
    y: f64,
}

fn receive(
    window: &WebviewWindow,
    args: ICoreWebView2WebMessageReceivedEventArgs,
) -> windows_core::Result<()> {
    // All Tauri IPC shares this callback. Ignore ordinary messages before
    // touching their contents (which can include large binary transfers).
    let Ok(files) = (unsafe {
        args.cast::<ICoreWebView2WebMessageReceivedEventArgs2>()?
            .AdditionalObjects()
    }) else {
        return Ok(());
    };
    let mut count = 0;
    unsafe { files.Count(&mut count)? };
    if count == 0 {
        return Ok(());
    }
    let mut value = Default::default();
    let source = unsafe {
        args.Source(&mut value)?;
        take_pwstr(value)
    };
    if !is_local_origin(&source, cfg!(debug_assertions)) {
        return Ok(());
    }
    let message = unsafe {
        args.TryGetWebMessageAsString(&mut value)?;
        take_pwstr(value)
    };
    let Ok(point) = serde_json::from_str::<DropPoint>(&message) else {
        return Ok(());
    };
    let state = window.state::<AppState>();
    let drop = paths(files, count)
        .ok()
        .and_then(|paths| state.issue_drop(window.label(), paths, point.x, point.y));
    // A non-file object (for example a virtual shell item) has no usable
    // path. Let the existing import error UI handle an unissued ticket.
    let _ = window.emit(
        "plumb-file-drop",
        drop.unwrap_or(crate::FileDrop {
            ticket: String::new(),
            x: point.x,
            y: point.y,
        }),
    );
    Ok(())
}

fn paths(
    files: ICoreWebView2ObjectCollectionView,
    count: u32,
) -> windows_core::Result<Vec<PathBuf>> {
    let mut paths = Vec::new();
    for index in 0..count {
        let path = unsafe {
            let file = files.GetValueAtIndex(index)?.cast::<ICoreWebView2File>()?;
            let mut value = Default::default();
            file.Path(&mut value)?;
            PathBuf::from(take_pwstr(value))
        };
        if !path.is_absolute() {
            return Ok(Vec::new());
        }
        paths.push(path);
    }
    Ok(paths)
}

pub fn install(window: WebviewWindow) -> tauri::Result<()> {
    window.clone().with_webview(move |webview| {
        let listener = WebMessageReceivedEventHandler::create(Box::new(move |_, args| {
            if let Some(args) = args {
                receive(&window, args)?;
            }
            Ok(())
        }));
        let result = unsafe {
            webview.controller().CoreWebView2().and_then(|core| {
                let mut token = 0;
                core.add_WebMessageReceived(&listener, &mut token)
            })
        };
        if let Err(error) = result {
            eprintln!("Could not register Explorer file drops: {error}");
        }
    })
}
