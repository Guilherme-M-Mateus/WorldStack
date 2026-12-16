// apps/desktop/src-tauri/src/ai.rs
use serde_json::{json, Value as V};
use std::{collections::HashMap, sync::Mutex, time::Duration};
use tauri::{ipc::Channel, State};

/// Running requests by id, so the webview can stop one.
#[derive(Default)]
pub struct Jobs(Mutex<HashMap<String, Box<dyn Fn() + Send>>>);

fn entry() -> Result<keyring::Entry, String> {
    keyring::Entry::new("WorldStack", "ai-provider").map_err(|e| e.to_string())
}
fn saved() -> Option<V> {
    serde_json::from_str(&entry().ok()?.get_password().ok()?).ok()
}
/// https anywhere; plain http only to this computer (Ollama, LM Studio).
fn endpoint(base: &str) -> Result<reqwest::Url, String> {
    let url = reqwest::Url::parse(base).map_err(|_| "invalid endpoint")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if !(url.scheme() == "https" || url.scheme() == "http" && local)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("invalid endpoint".into());
    }
    Ok(url)
}

#[tauri::command]
pub fn ai_configure(kind: String, base: String, key: Option<String>) -> Result<(), String> {
    if kind != "anthropic" && kind != "openai" {
        return Err("invalid provider".into());
    }
    endpoint(&base)?;
    // A key stays bound to the provider and endpoint it was entered for.
    let key = match key {
        Some(k) => k,
        None => saved()
            .filter(|c| c["kind"] == kind.as_str() && c["base"] == base.as_str())
            .and_then(|c| c["key"].as_str().map(String::from))
            .unwrap_or_default(),
    };
    entry()?
        .set_password(&json!({ "kind": kind, "base": base, "key": key }).to_string())
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn ai_status() -> V {
    saved().map_or(V::Null, |c| {
        json!({ "kind": c["kind"], "base": c["base"], "hasKey": c["key"].as_str().is_some_and(|k| !k.is_empty()) })
    })
}

#[tauri::command]
pub async fn ai_stream(jobs: State<'_, Jobs>, id: String, body: String, on: Channel<Vec<u8>>) -> Result<(), String> {
    let c = saved().ok_or("Set up the assistant in Settings first")?;
    let kind = c["kind"].as_str().unwrap_or_default().to_string();
    let key = c["key"].as_str().unwrap_or_default().to_string();
    let mut url = endpoint(c["base"].as_str().unwrap_or_default())?;
    let path = url.path().trim_end_matches('/').to_string()
        + if kind == "anthropic" { "/v1/messages" } else { "/chat/completions" };
    url.set_path(&path);
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.post(url).header("content-type", "application/json").body(body);
    if kind == "anthropic" {
        req = req
            .header("x-api-key", key)
            .header("anthropic-version", "2026-10-21")
            .header("anthropic-beta", "server-side-fallback-2026-07-01");
    } else if !key.is_empty() {
        req = req.bearer_auth(key);
    }
    let task = tauri::async_runtime::spawn(async move {
        let mut res = req.send().await.map_err(|_| "Could not reach the provider".to_string())?;
        if !res.status().is_success() {
            let status = res.status().as_u16();
            let text = res.text().await.unwrap_or_default();
            return Err(format!("Provider error {status}: {}", text.chars().take(600).collect::<String>()));
        }
        while let Some(chunk) = res.chunk().await.map_err(|_| "Connection lost".to_string())? {
            on.send(chunk.to_vec()).map_err(|e| e.to_string())?;
        }
        on.send(Vec::new()).map_err(|e| e.to_string()) // empty chunk: end of stream
    });
    let abort = task.inner().abort_handle();
    jobs.0.lock().unwrap().insert(id.clone(), Box::new(move || abort.abort()));
    let result = task.await;
    jobs.0.lock().unwrap().remove(&id);
    result.unwrap_or_else(|_| Err("Stopped".into()))
}

#[tauri::command]
pub fn ai_cancel(jobs: State<'_, Jobs>, id: String) {
    if let Some(stop) = jobs.0.lock().unwrap().remove(&id) {
        stop()
    }
}
