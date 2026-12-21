#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod ai;
mod assets;
mod http;
mod mcp;
mod open5e;
mod storage;
use std::{fs, sync::Mutex};
use storage::Storage;
use tauri::{Manager, State};
#[tauri::command]
async fn choose(state: State<'_, Mutex<Storage>>) -> Result<Option<String>, String> {
    let Some(dir) = rfd::AsyncFileDialog::new().pick_folder().await else {
        return Ok(None);
    };
    let root = dir.path().canonicalize().map_err(|e| e.to_string())?;
    let mut s = state.lock().unwrap();
    let id = s.roots.len();
    s.roots.push(root);
    Ok(Some(id.to_string()))
}
struct Slot(String, #[allow(dead_code)] fs::File);
#[tauri::command]
fn credential(
    slot: State<Slot>,
    key: String,
    value: Option<String>,
) -> Result<Option<String>, String> {
    let entry = keyring::Entry::new("WorldStack", &format!("{}/{}", key, slot.0))
        .map_err(|e| e.to_string())?;
    if let Some(v) = value {
        entry.set_password(&v).map_err(|e| e.to_string())?;
        Ok(None)
    } else {
        match entry.get_password() {
            Ok(v) => Ok(Some(v)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(e.to_string()),
        }
    }
}
fn main() {
    tauri::Builder::default()
        .manage(Mutex::new(Storage::default()))
        .manage(ai::Jobs::default())
        .manage(mcp::Mcp::default())
        .setup(|app| {
            let dir = app.path().app_local_data_dir()?;
            fs::create_dir_all(&dir)?;
            app.state::<Mutex<Storage>>().lock().unwrap().app = Some(dir.join("rules"));
            for n in 0..100 {
                let file = fs::File::options()
                    .create(true)
                    .write(true)
                    .truncate(false)
                    .open(dir.join(format!("window-{n}")))?;
                if file.try_lock().is_ok() {
                    app.manage(Slot(n.to_string(), file));
                    return Ok(());
                }
            }
            Err("No free window slot".into())
        })
        .invoke_handler(tauri::generate_handler![
            storage::storage,
            choose,
            credential,
            http::http,
            ai::ai_configure,
            ai::ai_status,
            ai::ai_stream,
            ai::ai_cancel,
            mcp::mcp_start,
            mcp::mcp_reply,
            mcp::mcp_stop,
            open5e::open5e,
            assets::fetch_image
        ])
        .run(tauri::generate_context!())
        .expect("WorldStack failed to start")
}
