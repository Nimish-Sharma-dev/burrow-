fn main() {
    #[cfg(target_os = "windows")]
    {
        // Use a path without apostrophes so tauri-winres doesn't emit `\'` that rc.exe rejects.
        let mut icon = std::path::PathBuf::from("icons/icon.ico");
        if let Ok(abs) = std::fs::canonicalize(&icon) {
            if abs.to_string_lossy().contains('\'') {
                let tmp = std::env::temp_dir().join("burrow-win-icon.ico");
                if !tmp.to_string_lossy().contains('\'') && std::fs::copy(&abs, &tmp).is_ok() {
                    icon = tmp;
                }
            } else {
                icon = abs;
            }
        }
        let attrs = tauri_build::Attributes::new().windows_attributes(
            tauri_build::WindowsAttributes::new().window_icon_path(icon),
        );
        tauri_build::try_build(attrs).expect("failed to run tauri-build");
    }
    #[cfg(not(target_os = "windows"))]
    tauri_build::build();
}
