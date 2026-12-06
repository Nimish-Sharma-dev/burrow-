use base64::Engine;
use serde_json::{json, Value};
use std::{collections::HashMap, fs, path::{Path, PathBuf}};
use tauri::{AppHandle, Manager};

mod linkpreview;
mod vault;

const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;

fn pets_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("pets");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let readme = dir.join("README.txt");
    if !readme.exists() {
        let _ = fs::write(
            &readme,
            "Drop pet pack folders in here.\r\n\r\nEach folder needs a manifest.json and its images.\r\nSee pets-template/ in the Burrow project and docs/PET_PACKS.md for the format.\r\nThen open Burrow > Pet and press Reload.\r\n",
        );
    }
    Ok(dir)
}

fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id != "."
        && id != ".."
        && !id.contains('/')
        && !id.contains('\\')
        && !id.contains(':')
}

fn mime_for(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_ascii_lowercase().as_str() {
        "png" => Some("image/png"),
        "webp" => Some("image/webp"),
        "gif" => Some("image/gif"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "svg" => Some("image/svg+xml"),
        "json" => Some("application/json"),
        _ => None,
    }
}

fn collect_files(root: &Path, dir: &Path, out: &mut HashMap<String, String>) -> Result<(), String> {
    for entry in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let meta = entry.metadata().map_err(|e| e.to_string())?;
        if meta.is_dir() {
            collect_files(root, &path, out)?;
        } else if meta.is_file() && meta.len() <= MAX_FILE_BYTES {
            if let Some(mime) = mime_for(&path) {
                if mime == "application/json" {
                    continue;
                }
                let rel = path
                    .strip_prefix(root)
                    .map_err(|e| e.to_string())?
                    .to_string_lossy()
                    .replace('\\', "/");
                let bytes = fs::read(&path).map_err(|e| e.to_string())?;
                let b64 = base64::engine::general_purpose::STANDARD.encode(bytes);
                out.insert(rel, format!("data:{};base64,{}", mime, b64));
            }
        }
    }
    Ok(())
}

/// Lists pet packs found in the user's pets folder (the bundled hamster is handled by the frontend).
#[tauri::command(async)]
fn list_pet_packs(app: AppHandle) -> Result<Vec<Value>, String> {
    let dir = pets_dir(&app)?;
    let mut packs = Vec::new();
    for entry in fs::read_dir(&dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let id = entry.file_name().to_string_lossy().to_string();
        let manifest_path = path.join("manifest.json");
        if !manifest_path.exists() {
            continue;
        }
        match fs::read_to_string(&manifest_path)
            .map_err(|e| e.to_string())
            .and_then(|s| serde_json::from_str::<Value>(&s).map_err(|e| e.to_string()))
        {
            Ok(m) => packs.push(json!({
                "id": id,
                "name": m.get("name").and_then(|v| v.as_str()).unwrap_or(&id),
                "author": m.get("author").and_then(|v| v.as_str()).unwrap_or(""),
                "error": Value::Null
            })),
            Err(e) => packs.push(json!({
                "id": id, "name": id, "author": "",
                "error": format!("manifest.json is not valid: {}", e)
            })),
        }
    }
    packs.sort_by(|a, b| a["name"].as_str().cmp(&b["name"].as_str()));
    Ok(packs)
}

/// Returns a pack's manifest plus every image in it as data URLs.
#[tauri::command(async)]
fn read_pet_pack(app: AppHandle, id: String) -> Result<Value, String> {
    if !safe_id(&id) {
        return Err("Invalid pack name".into());
    }
    let root = pets_dir(&app)?.join(&id);
    let manifest: Value = serde_json::from_str(
        &fs::read_to_string(root.join("manifest.json")).map_err(|e| e.to_string())?,
    )
    .map_err(|e| format!("manifest.json is not valid: {}", e))?;
    let mut files = HashMap::new();
    collect_files(&root, &root, &mut files)?;
    Ok(json!({ "manifest": manifest, "files": files }))
}

#[tauri::command]
fn open_pets_folder(app: AppHandle) -> Result<(), String> {
    let dir = pets_dir(&app)?;
    #[cfg(target_os = "windows")]
    let cmd = "explorer";
    #[cfg(target_os = "macos")]
    let cmd = "open";
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let cmd = "xdg-open";
    std::process::Command::new(cmd)
        .arg(dir)
        .spawn()
        .map(|_| ())
        .map_err(|e| e.to_string())
}

/// Fetches title, description and image of a web page, for chat link cards.
#[tauri::command(async)]
fn fetch_link_preview(url: String) -> Result<linkpreview::Preview, String> {
    linkpreview::fetch_preview(url.trim(), false)
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    app.exit(0);
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            // Position and reveal the transparent pet window from Rust on startup so WebView2
            // lays out its viewport immediately instead of staying throttled while hidden.
            if let Some(pet) = app.get_webview_window("pet") {
                if let Ok(Some(mon)) = pet.primary_monitor() {
                    let sf = mon.scale_factor();
                    let wa = mon.work_area();
                    let sz = pet.outer_size().unwrap_or(tauri::PhysicalSize::new(
                        (320.0 * sf).round() as u32,
                        (340.0 * sf).round() as u32,
                    ));
                    let w = if sz.width > 0 { sz.width as i32 } else { (320.0 * sf).round() as i32 };
                    let h = if sz.height > 0 { sz.height as i32 } else { (340.0 * sf).round() as i32 };
                    let x = wa.position.x + wa.size.width as i32 - w - (24.0 * sf).round() as i32;
                    let y = wa.position.y + wa.size.height as i32 - h + (20.0 * sf).round() as i32;
                    let _ = pet.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(x, y)));
                }
                let _ = pet.set_always_on_top(true);
                let _ = pet.show();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            list_pet_packs,
            read_pet_pack,
            open_pets_folder,
            quit_app,
            fetch_link_preview,
            vault::vault_default_path,
            vault::vault_open,
            vault::vault_list,
            vault::vault_read,
            vault::vault_write,
            vault::vault_read_data_url,
            vault::vault_write_binary,
            vault::vault_mkdir,
            vault::vault_rename,
            vault::vault_trash,
            vault::vault_history_save,
            vault::vault_history_list,
            vault::vault_history_read,
            vault::vault_open_path,
            vault::vault_reveal,
            vault::open_url
        ])
        .run(tauri::generate_context!())
        .expect("error while running Burrow");
}
