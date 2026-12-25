fn main() {
    // Rebuild the embedded Windows resource even when only the artwork changes.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "ai_speech",
            "chat",
            "audio_job",
            "audio_recovery",
            "ai_settings",
            "ai_configure",
            "ai_prepare",
            "ai_editor_text",
            "ai_cancel",
            "bootstrap",
            "snapshot",
            "search",
            "history",
            "mutate",
            "pick_attachments",
            "import_drop",
            "read_calendar",
            "paste_attachment",
            "save_attachment",
            "save_note_markdown",
            "attachment_src",
            "media_root",
            "open_external",
            "create_backup",
            "restore_backup",
            "arm_close",
        ]),
    ))
    .expect("failed to configure Plumb IPC");
}
