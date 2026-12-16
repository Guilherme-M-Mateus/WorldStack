// apps/desktop/src-tauri/src/mcp.rs
use std::{
    collections::HashMap,
    io::Read,
    sync::{atomic::{AtomicU64, Ordering}, mpsc, Arc, Mutex},
    thread,
    time::Duration,
};
use tauri::{Emitter, State, WebviewWindow};

#[derive(Default)]
pub struct Mcp {
    server: Mutex<Option<Arc<tiny_http::Server>>>,
    waiting: Arc<Mutex<HashMap<u64, mpsc::Sender<String>>>>,
}

fn reply(req: tiny_http::Request, status: u16, body: String) {
    let json = tiny_http::Header::from_bytes("Content-Type", "application/json").unwrap();
    let _ = req.respond(tiny_http::Response::from_string(body).with_status_code(status).with_header(json));
}

// Global, so ids stay unique when the server restarts while an old request still waits.
static NEXT_ID: AtomicU64 = AtomicU64::new(0);

/// Serves http://127.0.0.1:<port>/mcp and hands each request body to this window's webview.
#[tauri::command]
pub fn mcp_start(window: WebviewWindow, state: State<'_, Mcp>, port: u16, token: String) -> Result<(), String> {
    if token.len() < 32 || port < 1024 {
        return Err("invalid MCP settings".into());
    }
    let server = Arc::new(
        tiny_http::Server::http(("127.0.0.1", port)).map_err(|e| format!("Port {port} is not available: {e}"))?,
    );
    if let Some(old) = state.server.lock().unwrap().replace(server.clone()) {
        old.unblock();
    }
    let waiting = state.waiting.clone();
    thread::spawn(move || {
        for mut req in server.incoming_requests() {
            let header = |name: &'static str| req.headers().iter().find(|h| h.field.equiv(name)).map(|h| h.value.as_str().to_owned());
            let (origin, auth) = (header("Origin"), header("Authorization"));
            if req.url() != "/mcp" {
                reply(req, 404, String::new());
                continue;
            }
            // Browsers always send Origin and MCP clients don't: refusing it keeps web pages out (DNS rebinding).
            if origin.is_some() {
                reply(req, 403, String::new());
                continue;
            }
            if auth.as_deref() != Some(format!("Bearer {token}").as_str()) {
                reply(req, 401, String::new());
                continue;
            }
            if *req.method() != tiny_http::Method::Post {
                reply(req, 405, String::new());
                continue;
            }
            let mut body = String::new();
            if req.as_reader().take(1 << 20).read_to_string(&mut body).is_err() {
                reply(req, 400, String::new());
                continue;
            }
            let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
            let (tx, rx) = mpsc::channel();
            waiting.lock().unwrap().insert(id, tx);
            let sent = window.emit_to(window.label(), "mcp", serde_json::json!({ "id": id, "body": body }));
            let answer = sent.ok().and_then(|_| rx.recv_timeout(Duration::from_secs(120)).ok());
            waiting.lock().unwrap().remove(&id);
            match answer {
                Some(a) if a.is_empty() => reply(req, 202, a),
                Some(a) => reply(req, 200, a),
                None => reply(req, 504, String::new()),
            }
        }
    });
    Ok(())
}

#[tauri::command]
pub fn mcp_reply(state: State<'_, Mcp>, id: u64, body: String) {
    if let Some(tx) = state.waiting.lock().unwrap().remove(&id) {
        let _ = tx.send(body);
    }
}

#[tauri::command]
pub fn mcp_stop(state: State<'_, Mcp>) {
    if let Some(server) = state.server.lock().unwrap().take() {
        server.unblock();
    }
}
