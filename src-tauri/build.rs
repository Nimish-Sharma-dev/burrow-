fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        tauri_build::build();
        return;
    }

    println!("cargo:rerun-if-changed=icons/icon.ico");
    let source = std::env::current_dir().unwrap().join("icons/icon.ico");
    if !source.to_string_lossy().contains('\'') {
        tauri_build::build();
        return;
    }

    // tauri-winres canonicalizes the icon path and escapes apostrophes in a
    // way that rc.exe cannot read. Compile from a temporary icon copy.
    let unique = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!("burrow-icon-{}-{unique}", std::process::id()));
    assert!(
        !dir.to_string_lossy().contains('\''),
        "Windows resource compilation needs a temporary directory without apostrophes"
    );
    std::fs::create_dir(&dir).expect("create temporary icon directory");
    let icon = dir.join("icon.ico");
    std::fs::copy(source, &icon).expect("copy temporary icon");
    let attributes = tauri_build::Attributes::new().windows_attributes(
        tauri_build::WindowsAttributes::new().window_icon_path(&icon),
    );
    let result = tauri_build::try_build(attributes);
    let _ = std::fs::remove_file(icon);
    let _ = std::fs::remove_dir(dir);
    result.expect("failed to build Tauri application");
}
