fn main() {
    println!("cargo:rerun-if-changed=extractor");
    println!("cargo:rerun-if-changed=Cargo.lock");
    let out = std::env::var_os("OUT_DIR").unwrap();
    for source in [
        "../scripts/build-ics.mjs",
        "../src/lib/wiki-engine.ts",
        "../src/lib/wiki-links.ts",
        "../src/lib/markdown-structure.ts",
        "../src/lib/markdown-symbols.ts",
        "../src/lib/markdown-search-text.ts",
        "../src/lib/calendar",
        "../src/lib/date.ts",
        "../src/lib/space.ts",
        "../package-lock.json",
    ] {
        println!("cargo:rerun-if-changed={source}");
    }
    assert!(std::process::Command::new("node")
        .current_dir("..")
        .arg("scripts/build-ics.mjs")
        .arg(&out)
        .status()
        .expect("build calendar and wiki engines")
        .success());
    // Separate target directory avoids recursively locking the host build.
    let status = std::process::Command::new(std::env::var_os("CARGO").unwrap())
        .args([
            "build",
            "--locked",
            "--release",
            "-p",
            "plumb-extractor",
            "--target",
            "wasm32-unknown-unknown",
            "--target-dir",
        ])
        .arg(&out)
        .env_remove("CARGO_ENCODED_RUSTFLAGS")
        .env(
            "RUSTFLAGS",
            r#"--cfg getrandom_backend="unsupported" -C link-arg=--max-memory=268435456"#,
        )
        .status()
        .expect("build document extractor");
    assert!(
        status.success(),
        "install the wasm32-unknown-unknown Rust target for development"
    );
    // Rebuild the embedded Windows resource even when only the artwork changes.
    println!("cargo:rerun-if-changed=icons");
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "ai_speech",
            "speech_settings",
            "speech_configure",
            "speech_model",
            "speech_file",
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
            "snapshot_text",
            "search",
            "history",
            "mutate",
            "storage_report",
            "cleanup_storage",
            "pick_attachments",
            "import_drop",
            "cancel_audio_import",
            "read_calendar",
            "calendar_import",
            "calendar_accounts",
            "paste_attachment",
            "begin_recording",
            "append_recording",
            "save_recording",
            "download_recording",
            "discard_recording",
            "save_attachment",
            "save_note_markdown",
            "begin_transfer",
            "end_transfer",
            "transfer_progress",
            "read_transfer",
            "write_transfer",
            "prepare_notes",
            "transfer_image",
            "discard_notes",
            "commit_notes",
            "import_result",
            "transfer_snapshot",
            "export_notes",
            "save_pdf",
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
