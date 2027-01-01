//! Burrow relay server.
//!
//! Two people share one "space". The server never needs to understand notes: it stores an
//! ordered log of opaque CRDT updates (plus renames, deletes and attachment pointers) and
//! forwards them. Clients replay the log from the last sequence number they saw, so
//! going offline and coming back just works.

use axum::{
    body::Bytes,
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        DefaultBodyLimit, Path, Query, State,
    },
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post, put},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use futures_util::{SinkExt, StreamExt};
use rand::Rng;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::sync::mpsc;
use tower_http::cors::CorsLayer;

const MAX_MEMBERS: i64 = 2;
const INVITE_TTL_SECS: i64 = 7 * 24 * 3600;
const MAX_BLOB: usize = 25 * 1024 * 1024;
const INVITE_ALPHABET: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";

type Shared = Arc<App>;
type ApiResult = Result<Json<Value>, (StatusCode, Json<Value>)>;

struct Conn {
    id: u64,
    user: String,
    path: String,
    tx: mpsc::UnboundedSender<String>,
}

#[derive(Default)]
struct Hub {
    conns: HashMap<String, Vec<Conn>>,           // space -> connections
    aware: HashMap<(String, String, String), String>, // (space, path, user) -> last awareness payload
}

struct Config {
    retention_days: i64,     // delivered chat/feed/pet operations are removed after this many days
    device_ttl_days: i64,    // a device not seen for this long no longer holds back pruning
    blob_grace_secs: i64,    // unreferenced uploads are kept this long (they may be about to be announced)
    prune_every_secs: u64,
}

struct App {
    order: Mutex<()>,   // handles one message at a time, so an event is always queued to everyone before the sender's acknowledgement
    cfg: Config,
    db_path: PathBuf,
    db: Mutex<Connection>,
    hub: Mutex<Hub>,
    blob_dir: PathBuf,
    next_conn: AtomicU64,
}

#[derive(Clone)]
struct User {
    id: String,
    space: String,
    name: String,
}

fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}
fn rand_hex(n: usize) -> String {
    let mut rng = rand::thread_rng();
    (0..n).map(|_| format!("{:x}", rng.gen_range(0..16))).collect()
}
fn token_hash(t: &str) -> String {
    format!("{:x}", Sha256::digest(t.as_bytes()))
}
fn invite_code() -> String {
    let mut rng = rand::thread_rng();
    let raw: Vec<char> = (0..10).map(|_| INVITE_ALPHABET[rng.gen_range(0..INVITE_ALPHABET.len())] as char).collect();
    format!("{}-{}", raw[..5].iter().collect::<String>(), raw[5..].iter().collect::<String>())
}
fn normalise_code(s: &str) -> String {
    let c: String = s.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_uppercase();
    if c.len() == 10 { format!("{}-{}", &c[..5], &c[5..]) } else { c }
}
fn clean_name(s: &str) -> String {
    s.trim().chars().filter(|c| !c.is_control()).take(40).collect()
}
fn clean_color(s: &str) -> String {
    let ok = s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit());
    if ok { s.to_string() } else { "#e7a548".into() }
}
fn err<T>(code: StatusCode, msg: &str) -> Result<T, (StatusCode, Json<Value>)> {
    Err((code, Json(json!({ "error": msg }))))
}
fn valid_token(s: &str) -> bool { !s.is_empty() && s.len() <= 64 && s.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') }
fn valid_path(p: &str) -> bool {
    !p.is_empty() && p.len() < 600 && !p.starts_with('/') && !p.split('/').any(|s| s.is_empty() || s == ".." || s.starts_with('.')) && !p.contains('\\')
}

impl App {
    fn user_by_token(&self, token: &str) -> Option<User> {
        if token.len() < 16 { return None; }
        let db = self.db.lock().unwrap();
        db.query_row(
            "SELECT id, space, name FROM users WHERE token_hash = ?1",
            params![token_hash(token)],
            |r| Ok(User { id: r.get(0)?, space: r.get(1)?, name: r.get(2)? }),
        )
        .optional()
        .ok()
        .flatten()
    }

    fn members(&self, space: &str) -> Vec<Value> {
        let online: HashMap<String, String> = {
            let hub = self.hub.lock().unwrap();
            let mut m = HashMap::new();
            if let Some(list) = hub.conns.get(space) {
                for c in list {
                    let e = m.entry(c.user.clone()).or_insert_with(String::new);
                    if !c.path.is_empty() { *e = c.path.clone(); }
                }
            }
            m
        };
        let db = self.db.lock().unwrap();
        let mut stmt = db.prepare("SELECT id, name, color FROM users WHERE space = ?1 ORDER BY created").unwrap();
        let rows = stmt
            .query_map(params![space], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
            .unwrap();
        rows.filter_map(|r| r.ok())
            .map(|(id, name, color)| {
                let on = online.get(&id);
                json!({ "id": id, "name": name, "color": color, "online": on.is_some(), "path": on.cloned().unwrap_or_default() })
            })
            .collect()
    }

    fn insert_event(&self, space: &str, kind: &str, path: &str, extra: &str, data: &[u8], author: &str) -> i64 {
        let db = self.db.lock().unwrap();
        db.execute(
            "INSERT INTO events (space, kind, path, extra, data, author, ts) VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![space, kind, path, extra, data, author, now()],
        )
        .unwrap();
        db.last_insert_rowid()
    }

    fn broadcast(&self, space: &str, except: Option<u64>, msg: &str) {
        let hub = self.hub.lock().unwrap();
        if let Some(list) = hub.conns.get(space) {
            for c in list {
                if Some(c.id) != except {
                    let _ = c.tx.send(msg.to_string());
                }
            }
        }
    }

    fn broadcast_presence(&self, space: &str) {
        let msg = json!({ "t": "presence", "members": self.members(space) }).to_string();
        self.broadcast(space, None, &msg);
    }

    fn blob_path(&self, space: &str, hash: &str) -> PathBuf {
        self.blob_dir.join(space).join(hash)
    }
}

fn init_db(db: &Connection) {
    db.execute_batch(
        "PRAGMA journal_mode = WAL;
         CREATE TABLE IF NOT EXISTS spaces (id TEXT PRIMARY KEY, name TEXT NOT NULL, created INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, space TEXT NOT NULL, name TEXT NOT NULL, color TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, created INTEGER NOT NULL);
         CREATE TABLE IF NOT EXISTS invites (code TEXT PRIMARY KEY, space TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);
         CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, space TEXT NOT NULL, kind TEXT NOT NULL, path TEXT NOT NULL, extra TEXT NOT NULL DEFAULT '', data BLOB, author TEXT NOT NULL, ts INTEGER NOT NULL);
         CREATE INDEX IF NOT EXISTS events_space ON events(space, seq);
         CREATE INDEX IF NOT EXISTS events_path ON events(space, path);
         CREATE TABLE IF NOT EXISTS devices (space TEXT NOT NULL, id TEXT NOT NULL, user TEXT NOT NULL, last_ack INTEGER NOT NULL DEFAULT 0, last_seen INTEGER NOT NULL, PRIMARY KEY (space, id));
         CREATE TABLE IF NOT EXISTS space_state (space TEXT PRIMARY KEY, pruned_upto INTEGER NOT NULL DEFAULT 0);",
    )
    .expect("database setup failed");
}

// ------------------------------------------------------------------ HTTP: pairing
#[derive(Deserialize)]
struct CreateReq { name: Option<String>, display_name: String, color: Option<String> }
#[derive(Deserialize)]
struct JoinReq { invite_code: String, display_name: String, color: Option<String> }

fn new_user(db: &Connection, space: &str, name: &str, color: &str) -> (String, String) {
    let id = rand_hex(8);
    let token = rand_hex(40);
    db.execute(
        "INSERT INTO users (id, space, name, color, token_hash, created) VALUES (?1,?2,?3,?4,?5,?6)",
        params![id, space, name, color, token_hash(&token), now()],
    )
    .unwrap();
    (id, token)
}
fn new_invite(db: &Connection, space: &str) -> String {
    db.execute("UPDATE invites SET used = 1 WHERE space = ?1 AND used = 0", params![space]).unwrap();
    let code = invite_code();
    db.execute("INSERT INTO invites (code, space, expires, used) VALUES (?1,?2,?3,0)", params![code, space, now() + INVITE_TTL_SECS]).unwrap();
    code
}

async fn create_space(State(app): State<Shared>, Json(req): Json<CreateReq>) -> ApiResult {
    let name = clean_name(&req.display_name);
    if name.is_empty() { return err(StatusCode::BAD_REQUEST, "Please enter your name"); }
    let space = rand_hex(12);
    let sname = clean_name(req.name.as_deref().unwrap_or("Our Burrow"));
    let db = app.db.lock().unwrap();
    db.execute("INSERT INTO spaces (id, name, created) VALUES (?1,?2,?3)", params![space, if sname.is_empty() { "Our Burrow".into() } else { sname }, now()]).unwrap();
    let (uid, token) = new_user(&db, &space, &name, &clean_color(req.color.as_deref().unwrap_or("")));
    let code = new_invite(&db, &space);
    Ok(Json(json!({ "space_id": space, "user_id": uid, "token": token, "invite_code": code })))
}

async fn join_space(State(app): State<Shared>, Json(req): Json<JoinReq>) -> ApiResult {
    let name = clean_name(&req.display_name);
    if name.is_empty() { return err(StatusCode::BAD_REQUEST, "Please enter your name"); }
    let code = normalise_code(&req.invite_code);
    let result = {
        let db = app.db.lock().unwrap();
        let inv: Option<(String, i64, i64)> = db
            .query_row("SELECT space, expires, used FROM invites WHERE code = ?1", params![code], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .optional()
            .unwrap();
        let (space, expires, used) = match inv { Some(x) => x, None => return err(StatusCode::NOT_FOUND, "That invite code was not found") };
        if used != 0 { return err(StatusCode::GONE, "That invite code has already been used"); }
        if expires < now() { return err(StatusCode::GONE, "That invite code has expired. Ask for a new one."); }
        let members: i64 = db.query_row("SELECT COUNT(*) FROM users WHERE space = ?1", params![space], |r| r.get(0)).unwrap();
        if members >= MAX_MEMBERS { return err(StatusCode::CONFLICT, "This space already has two people"); }
        let (uid, token) = new_user(&db, &space, &name, &clean_color(req.color.as_deref().unwrap_or("")));
        db.execute("UPDATE invites SET used = 1 WHERE code = ?1", params![code]).unwrap();
        let sname: String = db.query_row("SELECT name FROM spaces WHERE id = ?1", params![space], |r| r.get(0)).unwrap();
        (space, uid, token, sname)
    };
    app.broadcast_presence(&result.0);
    Ok(Json(json!({ "space_id": result.0, "user_id": result.1, "token": result.2, "space_name": result.3 })))
}

fn bearer(headers: &HeaderMap) -> String {
    headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()).and_then(|v| v.strip_prefix("Bearer ")).unwrap_or("").to_string()
}
fn authed(app: &App, headers: &HeaderMap) -> Result<User, (StatusCode, Json<Value>)> {
    match app.user_by_token(&bearer(headers)) { Some(u) => Ok(u), None => err(StatusCode::UNAUTHORIZED, "Not signed in to this space") }
}

async fn me(State(app): State<Shared>, headers: HeaderMap) -> ApiResult {
    let u = authed(&app, &headers)?;
    let invite: Option<String> = {
        let db = app.db.lock().unwrap();
        db.query_row("SELECT code FROM invites WHERE space = ?1 AND used = 0 AND expires > ?2 ORDER BY expires DESC LIMIT 1", params![u.space, now()], |r| r.get(0)).optional().unwrap()
    };
    let space_name: String = app.db.lock().unwrap().query_row("SELECT name FROM spaces WHERE id = ?1", params![u.space], |r| r.get(0)).unwrap_or_default();
    Ok(Json(json!({ "you": u.id, "space_id": u.space, "space_name": space_name, "members": app.members(&u.space), "invite_code": invite })))
}

async fn renew_invite(State(app): State<Shared>, headers: HeaderMap) -> ApiResult {
    let u = authed(&app, &headers)?;
    let db = app.db.lock().unwrap();
    let members: i64 = db.query_row("SELECT COUNT(*) FROM users WHERE space = ?1", params![u.space], |r| r.get(0)).unwrap();
    if members >= MAX_MEMBERS { return err(StatusCode::CONFLICT, "Both people have already joined"); }
    Ok(Json(json!({ "invite_code": new_invite(&db, &u.space) })))
}

// ------------------------------------------------------------------ HTTP: attachments
fn valid_hash(h: &str) -> bool { h.len() == 64 && h.chars().all(|c| c.is_ascii_hexdigit()) }

async fn put_blob(State(app): State<Shared>, Path(hash): Path<String>, headers: HeaderMap, body: Bytes) -> ApiResult {
    let u = authed(&app, &headers)?;
    if !valid_hash(&hash) { return err(StatusCode::BAD_REQUEST, "Bad hash"); }
    if body.len() > MAX_BLOB { return err(StatusCode::PAYLOAD_TOO_LARGE, "File is too large (limit 25 MB)"); }
    if format!("{:x}", Sha256::digest(&body)) != hash.to_lowercase() { return err(StatusCode::BAD_REQUEST, "Hash does not match the file"); }
    let p = app.blob_path(&u.space, &hash.to_lowercase());
    if let Some(dir) = p.parent() { let _ = std::fs::create_dir_all(dir); }
    if std::fs::write(&p, &body).is_err() { return err(StatusCode::INTERNAL_SERVER_ERROR, "Could not store the file"); }
    Ok(Json(json!({ "ok": true })))
}

async fn get_blob(State(app): State<Shared>, Path(hash): Path<String>, headers: HeaderMap) -> Response {
    let u = match authed(&app, &headers) { Ok(u) => u, Err(e) => return e.into_response() };
    if !valid_hash(&hash) { return StatusCode::BAD_REQUEST.into_response(); }
    match std::fs::read(app.blob_path(&u.space, &hash.to_lowercase())) {
        Ok(bytes) => ([(header::CONTENT_TYPE, "application/octet-stream")], bytes).into_response(),
        Err(_) => StatusCode::NOT_FOUND.into_response(),
    }
}

// ------------------------------------------------------------------ WebSocket
async fn ws_handler(ws: WebSocketUpgrade, Query(q): Query<HashMap<String, String>>, State(app): State<Shared>) -> Response {
    let token = q.get("token").cloned().unwrap_or_default();
    match app.user_by_token(&token) {
        Some(u) => ws.max_message_size(40 * 1024 * 1024).on_upgrade(move |s| handle_socket(s, app, u)),
        None => StatusCode::UNAUTHORIZED.into_response(),
    }
}

fn send(tx: &mpsc::UnboundedSender<String>, v: Value) { let _ = tx.send(v.to_string()); }

fn event_json(seq: i64, kind: &str, path: &str, extra: &str, data: &[u8], author: &str) -> Value {
    json!({ "t": "event", "seq": seq, "kind": kind, "path": path, "extra": extra, "data": B64.encode(data), "author": author })
}

async fn handle_socket(socket: WebSocket, app: Shared, user: User) {
    let (mut sink, mut stream) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();
    let id = app.next_conn.fetch_add(1, Ordering::SeqCst);
    app.hub.lock().unwrap().conns.entry(user.space.clone()).or_default().push(Conn { id, user: user.id.clone(), path: String::new(), tx: tx.clone() });
    let writer = tokio::spawn(async move {
        while let Some(m) = rx.recv().await {
            if sink.send(Message::Text(m)).await.is_err() { break; }
        }
    });
    app.broadcast_presence(&user.space);

    while let Some(Ok(msg)) = stream.next().await {
        match msg {
            Message::Text(t) => { let _turn = app.order.lock().unwrap(); handle_msg(&app, &user, id, &tx, &t) }
            Message::Close(_) => break,
            _ => {}
        }
    }

    {
        let mut hub = app.hub.lock().unwrap();
        if let Some(list) = hub.conns.get_mut(&user.space) { list.retain(|c| c.id != id); }
        let still = hub.conns.get(&user.space).map(|l| l.iter().any(|c| c.user == user.id)).unwrap_or(false);
        if !still { hub.aware.retain(|k, _| !(k.0 == user.space && k.2 == user.id)); }
        if !still {
            drop(hub);
            app.broadcast(&user.space, None, &json!({ "t": "aware_gone", "from": user.id }).to_string());
        }
    }
    app.broadcast_presence(&user.space);
    writer.abort();
}

fn handle_msg(app: &App, user: &User, conn: u64, tx: &mpsc::UnboundedSender<String>, text: &str) {
    let v: Value = match serde_json::from_str(text) { Ok(v) => v, Err(_) => return };
    let t = v["t"].as_str().unwrap_or("");
    let space = user.space.as_str();
    let mid = v["id"].clone();
    let str_of = |k: &str| v[k].as_str().unwrap_or("").to_string();
    let ack = |seq: i64| send(tx, json!({ "t": "ack", "id": mid, "seq": seq }));
    let fail = |m: &str| send(tx, json!({ "t": "error", "id": mid, "message": m }));

    match t {
        "hello" => {
            let mut since = v["since"].as_i64().unwrap_or(0);
            let device = str_of("device");
            if valid_token(&device) {
                let db = app.db.lock().unwrap();
                db.execute(
                    "INSERT INTO devices (space, id, user, last_ack, last_seen) VALUES (?1,?2,?3,0,?4) ON CONFLICT(space, id) DO UPDATE SET last_seen = ?4, user = ?3",
                    params![space, device, user.id, now()],
                ).unwrap();
            }
            // A device that is further behind than what has been pruned cannot be caught up incrementally.
            let pruned: i64 = app.db.lock().unwrap().query_row("SELECT COALESCE((SELECT pruned_upto FROM space_state WHERE space = ?1), 0)", params![space], |r| r.get(0)).unwrap();
            let resync = since > 0 && since < pruned;
            if resync { since = 0; }
            let (rows, max_seq) = {
                let db = app.db.lock().unwrap();
                let mut stmt = db.prepare("SELECT seq, kind, path, extra, data, author FROM events WHERE space = ?1 AND seq > ?2 ORDER BY seq").unwrap();
                let rows: Vec<Value> = stmt
                    .query_map(params![space, since], |r| {
                        let data: Option<Vec<u8>> = r.get(4)?;
                        Ok(event_json(r.get(0)?, &r.get::<_, String>(1)?, &r.get::<_, String>(2)?, &r.get::<_, String>(3)?, &data.unwrap_or_default(), &r.get::<_, String>(5)?))
                    })
                    .unwrap()
                    .filter_map(|r| r.ok())
                    .collect();
                let max: i64 = db.query_row("SELECT COALESCE(MAX(seq), 0) FROM events WHERE space = ?1", params![space], |r| r.get(0)).unwrap();
                (rows, max)
            };
            send(tx, json!({ "t": "welcome", "you": user.id, "members": app.members(space), "seq": max_seq, "since": since, "resync": resync, "pruned_upto": pruned }));
            for r in rows { send(tx, r); }
            send(tx, json!({ "t": "caught_up", "seq": max_seq }));
        }
        "doc" => {
            let path = str_of("path");
            let data = B64.decode(str_of("data")).unwrap_or_default();
            if !valid_path(&path) || data.is_empty() { return fail("Bad document update"); }
            let seq = app.insert_event(space, "doc", &path, "", &data, &user.id);
            ack(seq);
            app.broadcast(space, Some(conn), &event_json(seq, "doc", &path, "", &data, &user.id).to_string());
        }
        "compact" => {
            let path = str_of("path");
            let upto = v["upto"].as_i64().unwrap_or(0);
            let data = B64.decode(str_of("data")).unwrap_or_default();
            if !valid_path(&path) || data.is_empty() { return fail("Bad snapshot"); }
            {
                let db = app.db.lock().unwrap();
                db.execute("DELETE FROM events WHERE space = ?1 AND path = ?2 AND kind = 'doc' AND seq <= ?3", params![space, path, upto]).unwrap();
            }
            app.insert_event(space, "doc", &path, "", &data, &user.id);
        }
        "rename" => {
            let (from, to) = (str_of("from"), str_of("to"));
            let dir = v["dir"].as_bool().unwrap_or(false);
            if !valid_path(&from) || !valid_path(&to) { return fail("Bad path"); }
            {
                let db = app.db.lock().unwrap();
                if dir {
                    db.execute(
                        "UPDATE events SET path = ?1 || substr(path, length(?2) + 1) WHERE space = ?3 AND kind IN ('doc','blob') AND substr(path, 1, length(?2) + 1) = ?2 || '/'",
                        params![to, from, space],
                    ).unwrap();
                } else {
                    db.execute("UPDATE events SET path = ?1 WHERE space = ?2 AND path = ?3 AND kind IN ('doc','blob')", params![to, space, from]).unwrap();
                }
            }
            let kind = if dir { "renamedir" } else { "rename" };
            let seq = app.insert_event(space, kind, &from, &to, &[], &user.id);
            ack(seq);
            app.broadcast(space, Some(conn), &event_json(seq, kind, &from, &to, &[], &user.id).to_string());
        }
        "delete" => {
            let path = str_of("path");
            let dir = v["dir"].as_bool().unwrap_or(false);
            if !valid_path(&path) { return fail("Bad path"); }
            {
                let db = app.db.lock().unwrap();
                if dir {
                    db.execute("DELETE FROM events WHERE space = ?1 AND kind IN ('doc','blob') AND substr(path, 1, length(?2) + 1) = ?2 || '/'", params![space, path]).unwrap();
                } else {
                    db.execute("DELETE FROM events WHERE space = ?1 AND path = ?2 AND kind IN ('doc','blob')", params![space, path]).unwrap();
                }
            }
            let kind = if dir { "deletedir" } else { "delete" };
            let seq = app.insert_event(space, kind, &path, "", &[], &user.id);
            ack(seq);
            app.broadcast(space, Some(conn), &event_json(seq, kind, &path, "", &[], &user.id).to_string());
        }
        "blob" => {
            let (path, hash) = (str_of("path"), str_of("hash").to_lowercase());
            if !valid_path(&path) || !valid_hash(&hash) { return fail("Bad attachment"); }
            if !app.blob_path(space, &hash).exists() { return fail("Upload the file before announcing it"); }
            {
                let db = app.db.lock().unwrap();
                db.execute("DELETE FROM events WHERE space = ?1 AND path = ?2 AND kind = 'blob'", params![space, path]).unwrap();
            }
            let seq = app.insert_event(space, "blob", &path, &hash, &[], &user.id);
            ack(seq);
            app.broadcast(space, Some(conn), &event_json(seq, "blob", &path, &hash, &[], &user.id).to_string());
        }
        "aware" => {
            let path = str_of("path");
            let data = str_of("data");
            if !valid_path(&path) { return; }
            app.hub.lock().unwrap().aware.insert((space.to_string(), path.clone(), user.id.clone()), data.clone());
            app.broadcast(space, Some(conn), &json!({ "t": "aware", "path": path, "data": data, "from": user.id }).to_string());
        }
        "watch" => {
            let path = str_of("path");
            let cached: Vec<(String, String)> = {
                let hub = app.hub.lock().unwrap();
                hub.aware.iter().filter(|(k, _)| k.0 == space && k.1 == path && k.2 != user.id).map(|(k, d)| (k.2.clone(), d.clone())).collect()
            };
            for (from, data) in cached { send(tx, json!({ "t": "aware", "path": path, "data": data, "from": from })); }
        }
        "presence" => {
            let path = str_of("path");
            {
                let mut hub = app.hub.lock().unwrap();
                if let Some(list) = hub.conns.get_mut(space) { for c in list.iter_mut() { if c.id == conn { c.path = path.clone(); } } }
            }
            app.broadcast_presence(space);
        }
        "ack_seq" => {
            // A device reports the newest event it has safely stored. The server may forget events everyone has confirmed.
            let (device, seq) = (str_of("device"), v["seq"].as_i64().unwrap_or(0));
            if valid_token(&device) && seq > 0 {
                let db = app.db.lock().unwrap();
                db.execute("UPDATE devices SET last_ack = MAX(last_ack, ?3), last_seen = ?4 WHERE space = ?1 AND id = ?2", params![space, device, seq, now()]).unwrap();
            }
        }
        "chat" | "feed" | "petop" => {
            // Chat, feed and pet operations (message, post, outfit, gift, nudge, ...) share the ordered event log.
            let ekind = t.to_string();
            // The client gives every operation a unique "oid", so a resend after a lost ack is not stored twice.
            let op = &v["op"];
            let oid = op["oid"].as_str().unwrap_or("").to_string();
            let kind = op["op"].as_str().unwrap_or("").to_string();
            let raw = op.to_string();
            if oid.is_empty() || oid.len() > 64 || raw.len() > 64 * 1024 || kind.is_empty() { return fail("Bad message"); }
            {
                let db = app.db.lock().unwrap();
                let dup: Option<i64> = db
                    .query_row("SELECT seq FROM events WHERE space = ?1 AND kind = ?3 AND (extra = ?2 OR extra = 'read:' || ?2)", params![space, oid, ekind], |r| r.get(0))
                    .optional()
                    .unwrap();
                if let Some(seq) = dup { drop(db); ack(seq); return; }
                if ekind == "chat" && kind == "read" {
                    // Only the newest read marker per person matters.
                    db.execute("DELETE FROM events WHERE space = ?1 AND kind = 'chat' AND author = ?2 AND extra LIKE 'read:%'", params![space, user.id]).unwrap();
                }
            }
            // Deleting something really removes it: the earlier operations about the same item are erased from the log.
            {
                let id = op["id"].as_str().unwrap_or("");
                if valid_token(id) {
                    let db = app.db.lock().unwrap();
                    let purge = |needle: String| { let _ = db.execute("DELETE FROM events WHERE space = ?1 AND kind = ?2 AND instr(CAST(data AS TEXT), ?3) > 0", params![space, ekind, needle]); };
                    match (ekind.as_str(), kind.as_str()) {
                        ("chat", "del") => purge(format!("\"id\":\"{}\"", id)),
                        ("feed", "pdel") => { purge(format!("\"id\":\"{}\"", id)); purge(format!("\"post\":\"{}\"", id)); }
                        ("feed", "sdel") | ("feed", "cdel") => purge(format!("\"id\":\"{}\"", id)),
                        ("chat", "edit") => { let _ = db.execute("DELETE FROM events WHERE space = ?1 AND kind = 'chat' AND instr(CAST(data AS TEXT), ?2) > 0 AND instr(CAST(data AS TEXT), '\"op\":\"edit\"') > 0", params![space, format!("\"id\":\"{}\"", id)]); }
                        _ => {}
                    }
                }
            }
            let extra = if ekind == "chat" && kind == "read" { format!("read:{}", oid) } else { oid };
            let seq = app.insert_event(space, &ekind, &ekind, &extra, raw.as_bytes(), &user.id);
            ack(seq);
            app.broadcast(space, Some(conn), &event_json(seq, &ekind, &ekind, &extra, raw.as_bytes(), &user.id).to_string());
        }
        "petcmd" => {
            // Live pet commands (wave, sleep, ...) are relayed to the other person and never stored.
            let cmd = v["cmd"].clone();
            if cmd.is_null() || cmd.to_string().len() > 2048 { return; }
            app.broadcast(space, Some(conn), &json!({ "t": "petcmd", "from": user.id, "cmd": cmd }).to_string());
        }
        "typing" => {
            let on = v["on"].as_bool().unwrap_or(false);
            app.broadcast(space, Some(conn), &json!({ "t": "typing", "from": user.id, "on": on }).to_string());
        }
        "ping" => send(tx, json!({ "t": "pong" })),
        _ => {}
    }
}

/// Forget what every active device has already confirmed, then delete uploads nothing refers to any more.
fn prune_space(app: &App, space: &str) -> (usize, usize) {
    let t = now();
    let (min_ack, devices): (Option<i64>, i64) = {
        let db = app.db.lock().unwrap();
        db.query_row("SELECT MIN(last_ack), COUNT(*) FROM devices WHERE space = ?1 AND last_seen > ?2", params![space, t - app.cfg.device_ttl_days * 86400], |r| Ok((r.get(0)?, r.get(1)?))).unwrap()
    };
    let mut removed = 0;
    if devices > 0 {
        if let Some(ack) = min_ack {
            let db = app.db.lock().unwrap();
            let cut = t - app.cfg.retention_days * 86400;
            let top: Option<i64> = db.query_row("SELECT MAX(seq) FROM events WHERE space = ?1 AND seq <= ?2 AND ts <= ?3 AND kind IN ('chat','feed','petop','rename','renamedir','delete','deletedir')", params![space, ack, cut], |r| r.get(0)).unwrap();
            if let Some(top) = top {
                removed = db.execute("DELETE FROM events WHERE space = ?1 AND seq <= ?2 AND ts <= ?3 AND kind IN ('chat','feed','petop','rename','renamedir','delete','deletedir')", params![space, ack, cut]).unwrap();
                db.execute("INSERT INTO space_state (space, pruned_upto) VALUES (?1, ?2) ON CONFLICT(space) DO UPDATE SET pruned_upto = MAX(pruned_upto, ?2)", params![space, top]).unwrap();
            }
        }
    }
    // Uploads that no remaining event mentions.
    let mut referenced = std::collections::HashSet::new();
    {
        let db = app.db.lock().unwrap();
        let mut stmt = db.prepare("SELECT kind, extra, data FROM events WHERE space = ?1 AND kind IN ('blob','chat','feed','petop')").unwrap();
        let rows = stmt.query_map(params![space], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<Vec<u8>>>(2)?))).unwrap();
        for row in rows.flatten() {
            if row.0 == "blob" { referenced.insert(row.1.to_lowercase()); }
            else if let Some(d) = row.2 { if let Ok(j) = serde_json::from_slice::<Value>(&d) { collect_hashes(&j, &mut referenced); } }
        }
    }
    let mut blobs = 0;
    if let Ok(rd) = std::fs::read_dir(app.blob_dir.join(space)) {
        for f in rd.flatten() {
            let name = f.file_name().to_string_lossy().to_string();
            let old = f.metadata().and_then(|m| m.modified()).ok().and_then(|m| m.elapsed().ok()).map(|e| e.as_secs() as i64 > app.cfg.blob_grace_secs).unwrap_or(false);
            if valid_hash(&name) && old && !referenced.contains(&name.to_lowercase()) && std::fs::remove_file(f.path()).is_ok() { blobs += 1; }
        }
    }
    (removed, blobs)
}
/// Keeps the database file small: fold the write-ahead log back in, and compact when a lot of it is empty pages.
fn maintain(app: &App) {
    let db = app.db.lock().unwrap();
    let _ = db.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
    let free: i64 = db.query_row("PRAGMA freelist_count", [], |r| r.get(0)).unwrap_or(0);
    let total: i64 = db.query_row("PRAGMA page_count", [], |r| r.get(0)).unwrap_or(1);
    if total > 256 && free * 10 > total * 4 {
        let _ = db.execute_batch("VACUUM;");
    }
}
fn collect_hashes(v: &Value, out: &mut std::collections::HashSet<String>) {
    match v {
        Value::String(s) => { if valid_hash(s) { out.insert(s.to_lowercase()); } }
        Value::Array(a) => a.iter().for_each(|x| collect_hashes(x, out)),
        Value::Object(o) => o.values().for_each(|x| collect_hashes(x, out)),
        _ => {}
    }
}
fn dir_size(p: &std::path::Path) -> u64 {
    std::fs::read_dir(p).map(|rd| rd.flatten().map(|e| { let m = e.metadata(); match m { Ok(m) if m.is_dir() => dir_size(&e.path()), Ok(m) => m.len(), _ => 0 } }).sum()).unwrap_or(0)
}

/// What the server is holding for this space, so you can see it for yourself.
async fn usage(State(app): State<Shared>, headers: HeaderMap) -> ApiResult {
    let u = authed(&app, &headers)?;
    let db_bytes: u64 = ["", "-wal"].iter().map(|x| std::fs::metadata(format!("{}{}", app.db_path.display(), x)).map(|m| m.len()).unwrap_or(0)).sum();
    let (kinds, devices, pruned, max_seq) = {
        let db = app.db.lock().unwrap();
        let mut stmt = db.prepare("SELECT kind, COUNT(*), COALESCE(SUM(LENGTH(data)),0) FROM events WHERE space = ?1 GROUP BY kind").unwrap();
        let kinds: Vec<Value> = stmt.query_map(params![u.space], |r| Ok(json!({ "kind": r.get::<_, String>(0)?, "count": r.get::<_, i64>(1)?, "bytes": r.get::<_, i64>(2)? }))).unwrap().flatten().collect();
        let mut st2 = db.prepare("SELECT d.id, COALESCE(u.name,''), d.last_ack, d.last_seen FROM devices d LEFT JOIN users u ON u.id = d.user WHERE d.space = ?1 ORDER BY d.last_seen DESC").unwrap();
        let devices: Vec<Value> = st2.query_map(params![u.space], |r| Ok(json!({ "id": r.get::<_, String>(0)?, "user": r.get::<_, String>(1)?, "last_ack": r.get::<_, i64>(2)?, "last_seen": r.get::<_, i64>(3)? }))).unwrap().flatten().collect();
        let pruned: i64 = db.query_row("SELECT COALESCE((SELECT pruned_upto FROM space_state WHERE space = ?1), 0)", params![u.space], |r| r.get(0)).unwrap();
        let max: i64 = db.query_row("SELECT COALESCE(MAX(seq),0) FROM events WHERE space = ?1", params![u.space], |r| r.get(0)).unwrap();
        (kinds, devices, pruned, max)
    };
    Ok(Json(json!({ "db_bytes": db_bytes, "blobs_bytes": dir_size(&app.blob_dir.join(&u.space)), "events": kinds, "devices": devices, "pruned_upto": pruned, "max_seq": max_seq, "retention_days": app.cfg.retention_days, "device_ttl_days": app.cfg.device_ttl_days })))
}

async fn health() -> &'static str { "burrow-server ok" }

#[tokio::main]
async fn main() {
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8787);
    let data_dir = PathBuf::from(std::env::var("DATA_DIR").unwrap_or_else(|_| "./data".into()));
    std::fs::create_dir_all(data_dir.join("blobs")).expect("cannot create the data folder");
    let db = Connection::open(data_dir.join("burrow.db")).expect("cannot open the database");
    init_db(&db);
    let envn = |k: &str, d: i64| std::env::var(k).ok().and_then(|v| v.parse().ok()).unwrap_or(d);
    let cfg = Config { retention_days: envn("RETENTION_DAYS", 30), device_ttl_days: envn("DEVICE_TTL_DAYS", 60), blob_grace_secs: envn("BLOB_GRACE_SECS", 86400), prune_every_secs: envn("PRUNE_EVERY_SECS", 600) as u64 };
    println!("Retention: {} days after everyone has it. Devices unseen for {} days stop holding things back.", cfg.retention_days, cfg.device_ttl_days);
    let app: Shared = Arc::new(App { order: Mutex::new(()), cfg, db_path: data_dir.join("burrow.db"), db: Mutex::new(db), hub: Mutex::new(Hub::default()), blob_dir: data_dir.join("blobs"), next_conn: AtomicU64::new(1) });

    let router = Router::new()
        .route("/health", get(health))
        .route("/api/spaces", post(create_space))
        .route("/api/join", post(join_space))
        .route("/api/me", get(me))
        .route("/api/invite/new", post(renew_invite))
        .route("/api/usage", get(usage))
        .route("/api/blob/:hash", put(put_blob).get(get_blob))
        .route("/ws", get(ws_handler))
        .layer(DefaultBodyLimit::max(MAX_BLOB + 1024))
        .layer(CorsLayer::permissive())
        .with_state(app.clone());

    {
        let app = app.clone();
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(std::time::Duration::from_secs(app.cfg.prune_every_secs)).await;
                let spaces: Vec<String> = { let db = app.db.lock().unwrap(); let mut st = db.prepare("SELECT id FROM spaces").unwrap(); let v: Vec<String> = st.query_map([], |r| r.get(0)).unwrap().flatten().collect(); v };
                for sp in spaces { let (e, b) = prune_space(&app, &sp); if e + b > 0 { println!("Pruned {} confirmed events and {} unused uploads", e, b); } }
                maintain(&app);
            }
        });
    }
    let addr = format!("0.0.0.0:{}", port);
    let listener = tokio::net::TcpListener::bind(&addr).await.expect("cannot bind the port");
    println!("Burrow server listening on {}  (data: {})", addr, data_dir.display());
    axum::serve(listener, router).await.expect("server error");
}
