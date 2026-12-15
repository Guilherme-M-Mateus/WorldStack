#[path = "../src/http.rs"]
mod http;
#[path = "../src/storage.rs"]
mod storage;
#[tauri::command]
fn credential() -> Option<String> {
    None
}

use std::{fs, sync::Mutex};
use storage::Storage;
use tauri::{AppHandle, State};

// Real webview, real IPC, isolated directory instead of a human operating a folder picker.
#[tauri::command]
fn choose(state: State<'_, Mutex<Storage>>) -> String {
    let mut s = state.lock().unwrap();
    let mut dir = s.roots[0].clone();
    if s.roots.len() > 3 {
        dir.push("guest");
        fs::create_dir_all(&dir).unwrap();
    }
    s.roots.push(dir);
    (s.roots.len() - 1).to_string()
}
#[tauri::command]
fn ready() {
    println!("Guest ready");
}
#[tauri::command]
fn finish(app: AppHandle, error: String) {
    if !error.is_empty() {
        eprintln!("{error}");
        app.exit(1)
    } else {
        println!("Webview persistence passed");
        app.exit(0)
    }
}
fn main() {
    let root = std::env::temp_dir().join(format!("worldstack-webview-{}", std::process::id()));
    fs::create_dir(&root).unwrap();
    std::env::set_var("XDG_CACHE_HOME", &root);
    std::env::set_var("XDG_DATA_HOME", &root);
    let mut state = Storage::default();
    state.roots.push(root.clone());
    tauri::Builder::default()
        .append_invoke_initialization_script(r#";window.addEventListener("error",event=>window.testError=[event.message,event.filename,event.lineno,event.target.src].join(" "),true);"#)
        .manage(Mutex::new(state))
        .invoke_handler(tauri::generate_handler![
            storage::storage,
            choose,
            finish,
            ready,
            http::http,
            credential
        ])
        .on_page_load(|view, payload| {
            if matches!(payload.event(), tauri::webview::PageLoadEvent::Finished) {
                let port = std::env::var("WORLDSTACK_TEST_PORT")
                    .ok()
                    .and_then(|v| v.parse::<u16>().ok())
                    .unwrap_or(0);
                view.eval(format!("const port={port};{}", include_str!("webview.js")))
                    .unwrap()
            }
        })
        .build(tauri::generate_context!())
        .unwrap()
        .run(move |_, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                let _ = fs::remove_dir_all(&root);
            }
        })
}
