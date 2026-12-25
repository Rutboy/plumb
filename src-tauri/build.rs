fn main() {
    println!("cargo:rerun-if-changed=extractor");
    println!("cargo:rerun-if-changed=Cargo.lock");
    let out = std::env::var_os("OUT_DIR").unwrap();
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
