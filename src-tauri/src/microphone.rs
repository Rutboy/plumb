use std::cell::RefCell;
use tauri::{Manager, Url, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};
use webview2_com::{
    take_pwstr, Microsoft::Web::WebView2::Win32::*, PermissionRequestedEventHandler,
};
use windows_core::Interface;

#[derive(Default)]
struct MicrophonePermission {
    approved: bool,
    pending: Option<(
        ICoreWebView2PermissionRequestedEventArgs,
        ICoreWebView2Deferral,
    )>,
}

thread_local! {
    // Permission callbacks and their COM deferrals belong to the WebView's UI thread.
    static MICROPHONE: RefCell<MicrophonePermission> = RefCell::default();
}

fn is_local_origin(uri: &str, development: bool) -> bool {
    let Ok(url) = Url::parse(uri) else {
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

fn complete_request(approved: bool) {
    let pending = MICROPHONE.with(|state| {
        let mut state = state.borrow_mut();
        state.approved = approved;
        state.pending.take()
    });
    if let Some((request, deferral)) = pending {
        unsafe {
            if approved {
                let _ = request.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW);
            }
            let _ = deferral.Complete();
        }
    }
}

fn request_microphone(
    window: &WebviewWindow,
    request: ICoreWebView2PermissionRequestedEventArgs,
) -> windows_core::Result<()> {
    let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
    unsafe { request.PermissionKind(&mut kind)? };
    if kind != COREWEBVIEW2_PERMISSION_KIND_MICROPHONE {
        return Ok(());
    }

    let uri = unsafe {
        let mut uri = Default::default();
        request.Uri(&mut uri)?;
        take_pwstr(uri)
    };
    let mut initiated = Default::default();
    unsafe {
        request.IsUserInitiated(&mut initiated)?;
        // Keep consent in this app session and out of the WebView site profile.
        request
            .cast::<ICoreWebView2PermissionRequestedEventArgs3>()?
            .SetSavesInProfile(false)?;
        request.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
    }
    if !initiated.as_bool() || !is_local_origin(&uri, cfg!(debug_assertions)) {
        return Ok(());
    }

    if MICROPHONE.with(|state| state.borrow().approved) {
        return unsafe { request.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW) };
    }
    if MICROPHONE.with(|state| state.borrow().pending.is_some()) {
        return Ok(());
    }
    let deferral = unsafe { request.GetDeferral()? };
    MICROPHONE.with(|state| state.borrow_mut().pending = Some((request, deferral)));

    let app = window.app_handle();
    let state = app.state::<crate::AppState>();
    let russian = state.store().ok().is_some_and(|store| {
        store
            .db
            .query_row(
                "SELECT coalesce(language='ru', 0) FROM settings WHERE id=1",
                [],
                |row| row.get::<_, bool>(0),
            )
            .unwrap_or(false)
    });
    let (message, allow, cancel) = if russian {
        (
            "Разрешить Plumb использовать микрофон для записи аудио?",
            "Разрешить",
            "Отмена",
        )
    } else {
        (
            "Allow Plumb to use the microphone to record audio?",
            "Allow",
            "Cancel",
        )
    };
    let app = app.clone();
    window
        .app_handle()
        .dialog()
        .message(message)
        .title("Plumb")
        .parent(window)
        .buttons(MessageDialogButtons::OkCancelCustom(
            allow.into(),
            cancel.into(),
        ))
        .show(move |approved| {
            let _ = app.run_on_main_thread(move || complete_request(approved));
        });
    Ok(())
}

pub fn install(window: WebviewWindow) -> tauri::Result<()> {
    window.clone().with_webview(move |webview| {
        let listener = PermissionRequestedEventHandler::create(Box::new(move |_, request| {
            if let Some(request) = request {
                request_microphone(&window, request)?;
            }
            Ok(())
        }));
        let result = unsafe {
            webview.controller().CoreWebView2().and_then(|core| {
                let mut token = 0;
                core.add_PermissionRequested(&listener, &mut token)
            })
        };
        if let Err(error) = result {
            eprintln!("Could not register the microphone permission dialog: {error}");
        }
    })
}

#[cfg(test)]
mod tests {
    use super::is_local_origin;

    #[test]
    fn limits_microphone_consent_to_the_bundled_or_explicit_dev_origin() {
        assert!(is_local_origin("http://tauri.localhost/notes", false));
        assert!(is_local_origin("http://127.0.0.1:1420/", true));
        for uri in [
            "http://tauri.localhost:1420/",
            "http://tauri.localhost.example.org/",
            "http://example.org@tauri.localhost/",
            "http://127.0.0.1:1420/",
            "https://tauri.localhost/",
        ] {
            assert!(!is_local_origin(uri, false), "{uri}");
        }
    }
}
