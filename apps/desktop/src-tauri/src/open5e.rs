// apps/desktop/src-tauri/src/open5e.rs
use std::time::Duration;

const ENDPOINTS: [&str; 8] = ["documents", "creatures", "spells", "items", "magicitems", "conditions", "rules", "feats"];

/// GET https://api.open5e.com/v2/<path>, where path is "<endpoint>/?<query>".
#[tauri::command]
pub async fn open5e(path: String) -> Result<String, String> {
    let valid = path.split_once('/').is_some_and(|(endpoint, query)| {
        ENDPOINTS.contains(&endpoint)
            && query.starts_with('?')
            && query[1..].chars().all(|c| c.is_ascii_alphanumeric() || "=&_-.,".contains(c))
    });
    if !valid {
        return Err("invalid Open5e path".into());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| e.to_string())?;
    let res = client
        .get(format!("https://api.open5e.com/v2/{path}"))
        .send()
        .await
        .map_err(|_| "Could not reach Open5e")?;
    if !res.status().is_success() {
        return Err(format!("Open5e error {}", res.status().as_u16()));
    }
    let bytes = res.bytes().await.map_err(|_| "Download interrupted")?;
    if bytes.len() > 40 * 1024 * 1024 {
        return Err("Open5e response too large".into());
    }
    String::from_utf8(bytes.to_vec()).map_err(|_| "Open5e sent invalid text".into())
}
