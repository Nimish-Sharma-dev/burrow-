// Vault file access. A vault is a normal folder of .md files plus attachments.
// Hidden folders (".burrow": history + trash) live inside it and are never exposed as notes.
use base64::Engine;
use serde::Serialize;
use std::{
    fs,
    path::{Component, Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

const MAX_BINARY: u64 = 25 * 1024 * 1024;
const HISTORY_KEEP: usize = 60;

fn root_path(root: &str) -> Result<PathBuf, String> {
    if root.trim().is_empty() {
        return Err("No vault selected".into());
    }
    let p = PathBuf::from(root);
    if !p.is_dir() {
        return Err(format!("Vault folder not found: {}", root));
    }
    Ok(p)
}

/// Validates a vault-relative path: no "..", no drive letters, no hidden components.
fn rel_path(rel: &str) -> Result<PathBuf, String> {
    let mut out = PathBuf::new();
    for comp in Path::new(rel).components() {
        match comp {
            Component::Normal(c) => {
                if c.to_string_lossy().starts_with('.') {
                    return Err("Hidden paths are not allowed".into());
                }
                out.push(c);
            }
            _ => return Err("Invalid path".into()),
        }
    }
    if out.as_os_str().is_empty() {
        return Err("Empty path".into());
    }
    Ok(out)
}

fn abs(root: &str, rel: &str) -> Result<PathBuf, String> {
    Ok(root_path(root)?.join(rel_path(rel)?))
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn mtime_ms(meta: &fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Serialize)]
pub struct Entry {
    path: String,
    is_dir: bool,
    mtime: u64,
    created: u64,
    size: u64,
}

fn walk(base: &Path, dir: &Path, out: &mut Vec<Entry>) -> Result<(), String> {
    for e in fs::read_dir(dir).map_err(|e| e.to_string())? {
        let e = e.map_err(|e| e.to_string())?;
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let md = e.metadata().map_err(|e| e.to_string())?;
        let rel = e
            .path()
            .strip_prefix(base)
            .map_err(|e| e.to_string())?
            .to_string_lossy()
            .replace('\\', "/");
        let created = md.created().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).map(|d| d.as_millis() as u64).unwrap_or_else(|| mtime_ms(&md));
        out.push(Entry { path: rel, is_dir: md.is_dir(), mtime: mtime_ms(&md), created, size: md.len() });
        if md.is_dir() {
            walk(base, &e.path(), out)?;
        }
    }
    Ok(())
}

fn mime_for(path: &Path) -> &'static str {
    match path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase().as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "pdf" => "application/pdf",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "m4a" => "audio/mp4",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        _ => "application/octet-stream",
    }
}

#[derive(Serialize)]
pub struct OpenResult {
    created: bool,
}

#[tauri::command(async)]
pub fn vault_default_path(app: AppHandle) -> Result<String, String> {
    let docs = app.path().document_dir().map_err(|e| e.to_string())?;
    Ok(docs.join("Burrow Vault").to_string_lossy().to_string())
}

#[tauri::command(async)]
pub fn vault_open(root: String) -> Result<OpenResult, String> {
    if root.trim().is_empty() {
        return Err("No vault selected".into());
    }
    let p = PathBuf::from(&root);
    fs::create_dir_all(&p).map_err(|e| e.to_string())?;
    let marker = p.join(".burrow");
    let created = !marker.exists();
    fs::create_dir_all(&marker).map_err(|e| e.to_string())?;
    Ok(OpenResult { created })
}

#[tauri::command(async)]
pub fn vault_list(root: String) -> Result<Vec<Entry>, String> {
    let base = root_path(&root)?;
    let mut out = Vec::new();
    walk(&base, &base, &mut out)?;
    Ok(out)
}

#[tauri::command(async)]
pub fn vault_read(root: String, rel: String) -> Result<String, String> {
    fs::read_to_string(abs(&root, &rel)?).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn vault_write(root: String, rel: String, content: String) -> Result<u64, String> {
    let path = abs(&root, &rel)?;
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    // Write to a temp file first so a crash never leaves a half-written note.
    let tmp = path.with_extension("burrow-tmp");
    let res = fs::write(&tmp, &content).and_then(|_| fs::rename(&tmp, &path));
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
        fs::write(&path, &content).map_err(|e| e.to_string())?;
    }
    let md = fs::metadata(&path).map_err(|e| e.to_string())?;
    Ok(mtime_ms(&md))
}

#[tauri::command(async)]
pub fn vault_read_data_url(root: String, rel: String) -> Result<String, String> {
    let path = abs(&root, &rel)?;
    let md = fs::metadata(&path).map_err(|e| e.to_string())?;
    if md.len() > MAX_BINARY {
        return Err("File is too large to preview".into());
    }
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    Ok(format!(
        "data:{};base64,{}",
        mime_for(&path),
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

/// Saves a pasted, dropped or synced file. Returns the final vault-relative path
/// (renamed if the name was taken, unless `overwrite` is true).
#[tauri::command(async)]
pub fn vault_write_binary(root: String, rel: String, data_base64: String, overwrite: Option<bool>) -> Result<String, String> {
    let mut path = abs(&root, &rel)?;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > MAX_BINARY {
        return Err("File is too large (limit 25 MB)".into());
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let stem = path.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let ext = path.extension().map(|s| format!(".{}", s.to_string_lossy())).unwrap_or_default();
    let mut n = 1;
    if !overwrite.unwrap_or(false) {
        while path.exists() {
            path.set_file_name(format!("{} ({}){}", stem, n, ext));
            n += 1;
        }
    }
    fs::write(&path, bytes).map_err(|e| e.to_string())?;
    let base = root_path(&root)?;
    Ok(path.strip_prefix(&base).map_err(|e| e.to_string())?.to_string_lossy().replace('\\', "/"))
}

#[tauri::command(async)]
pub fn vault_mkdir(root: String, rel: String) -> Result<(), String> {
    fs::create_dir_all(abs(&root, &rel)?).map_err(|e| e.to_string())
}

#[tauri::command(async)]
pub fn vault_rename(root: String, from: String, to: String) -> Result<(), String> {
    let a = abs(&root, &from)?;
    let b = abs(&root, &to)?;
    if !a.exists() {
        return Err("The original file no longer exists".into());
    }
    let case_only = from.to_lowercase() == to.to_lowercase();
    if b.exists() && !case_only {
        return Err("Something with that name already exists".into());
    }
    if let Some(parent) = b.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::rename(&a, &b).map_err(|e| e.to_string())
}

/// Moves to <vault>/.burrow/trash instead of deleting for good.
#[tauri::command(async)]
pub fn vault_trash(root: String, rel: String) -> Result<(), String> {
    let a = abs(&root, &rel)?;
    let trash = root_path(&root)?.join(".burrow").join("trash");
    fs::create_dir_all(&trash).map_err(|e| e.to_string())?;
    let name = a.file_name().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "item".into());
    fs::rename(&a, trash.join(format!("{}-{}", now_ms(), name))).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- version history
fn history_dir(root: &str, rel: &str) -> Result<PathBuf, String> {
    let clean = rel_path(rel)?;
    let key = clean.to_string_lossy().replace(['\\', '/', ':'], "__");
    Ok(root_path(root)?.join(".burrow").join("history").join(key))
}

fn history_ids(dir: &Path) -> Vec<u64> {
    let mut ids: Vec<u64> = fs::read_dir(dir)
        .map(|rd| {
            rd.filter_map(|e| e.ok())
                .filter_map(|e| e.path().file_stem().and_then(|s| s.to_str()).and_then(|s| s.parse::<u64>().ok()))
                .collect()
        })
        .unwrap_or_default();
    ids.sort_unstable();
    ids
}

#[tauri::command(async)]
pub fn vault_history_save(root: String, rel: String, content: String) -> Result<(), String> {
    let dir = history_dir(&root, &rel)?;
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    fs::write(dir.join(format!("{}.md", now_ms())), content).map_err(|e| e.to_string())?;
    let ids = history_ids(&dir);
    if ids.len() > HISTORY_KEEP {
        for id in &ids[..ids.len() - HISTORY_KEEP] {
            let _ = fs::remove_file(dir.join(format!("{}.md", id)));
        }
    }
    Ok(())
}

#[derive(Serialize)]
pub struct HistoryItem {
    id: u64,
    size: u64,
}

#[tauri::command(async)]
pub fn vault_history_list(root: String, rel: String) -> Result<Vec<HistoryItem>, String> {
    let dir = history_dir(&root, &rel)?;
    let mut ids = history_ids(&dir);
    ids.reverse();
    Ok(ids
        .into_iter()
        .map(|id| HistoryItem {
            id,
            size: fs::metadata(dir.join(format!("{}.md", id))).map(|m| m.len()).unwrap_or(0),
        })
        .collect())
}

#[tauri::command(async)]
pub fn vault_history_read(root: String, rel: String, id: u64) -> Result<String, String> {
    fs::read_to_string(history_dir(&root, &rel)?.join(format!("{}.md", id))).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- opening things
fn spawn(cmd: &str, args: &[String]) -> Result<(), String> {
    std::process::Command::new(cmd).args(args).spawn().map(|_| ()).map_err(|e| e.to_string())
}

#[cfg(target_os = "windows")]
const OPENER: &str = "explorer";
#[cfg(target_os = "macos")]
const OPENER: &str = "open";
#[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
const OPENER: &str = "xdg-open";

/// Opens a vault file in its default app (or a folder in the file manager).
#[tauri::command(async)]
pub fn vault_open_path(root: String, rel: String) -> Result<(), String> {
    let p = if rel.is_empty() { root_path(&root)? } else { abs(&root, &rel)? };
    spawn(OPENER, &[p.to_string_lossy().to_string()])
}

/// Shows a file selected in Explorer.
#[tauri::command(async)]
pub fn vault_reveal(root: String, rel: String) -> Result<(), String> {
    let p = if rel.is_empty() { root_path(&root)? } else { abs(&root, &rel)? };
    #[cfg(target_os = "windows")]
    {
        if p.is_file() {
            return spawn("explorer", &[format!("/select,{}", p.to_string_lossy())]);
        }
    }
    let target = if p.is_file() { p.parent().map(|x| x.to_path_buf()).unwrap_or(p.clone()) } else { p };
    spawn(OPENER, &[target.to_string_lossy().to_string()])
}

#[tauri::command(async)]
pub fn open_url(url: String) -> Result<(), String> {
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("Only web links can be opened".into());
    }
    spawn(OPENER, &[url])
}

// ---------------------------------------------------------------- trash clean-up and backups
/// Permanently removes items that have been in the trash longer than `days`.
#[tauri::command(async)]
pub fn vault_trash_purge(root: String, days: u64) -> Result<u32, String> {
    let trash = root_path(&root)?.join(".burrow").join("trash");
    if !trash.is_dir() {
        return Ok(0);
    }
    let cut = now_ms().saturating_sub(days * 86_400_000);
    let mut removed = 0;
    for e in fs::read_dir(&trash).map_err(|e| e.to_string())? {
        let e = e.map_err(|e| e.to_string())?;
        let name = e.file_name().to_string_lossy().to_string();
        // Trash entries are named "<milliseconds>-<original name>".
        if let Some(ts) = name.split('-').next().and_then(|s| s.parse::<u64>().ok()) {
            if ts < cut {
                let p = e.path();
                let r = if p.is_dir() { fs::remove_dir_all(&p) } else { fs::remove_file(&p) };
                if r.is_ok() {
                    removed += 1;
                }
            }
        }
    }
    Ok(removed)
}

fn backups_dir(root: &str) -> Result<PathBuf, String> {
    let dir = root_path(root)?.join(".burrow").join("backups");
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    Ok(dir)
}

/// Saves a backup zip inside the vault's hidden .burrow folder (it is never synced). Returns its full path.
#[tauri::command(async)]
pub fn backup_write(root: String, name: String, data_base64: String) -> Result<String, String> {
    if !name.ends_with(".zip") || name.contains('/') || name.contains('\\') || name.contains("..") || name.starts_with('.') {
        return Err("Invalid backup name".into());
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(data_base64.as_bytes()).map_err(|e| e.to_string())?;
    let path = backups_dir(&root)?.join(&name);
    fs::write(&path, bytes).map_err(|e| e.to_string())?;
    Ok(path.to_string_lossy().to_string())
}

#[tauri::command(async)]
pub fn backup_open_folder(root: String) -> Result<(), String> {
    spawn(OPENER, &[backups_dir(&root)?.to_string_lossy().to_string()])
}
