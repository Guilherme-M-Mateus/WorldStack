use serde_json::{json, Value as V};
use std::collections::HashMap;
#[tauri::command]
pub async fn http(
    url: String,
    method: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
) -> Result<V, String> {
    let url = reqwest::Url::parse(&url).map_err(|e| e.to_string())?;
    if !url.path().starts_with("/api/")
        || !(url.scheme() == "https"
            || url.scheme() == "http"
                && matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]")))
    {
        return Err("invalid server".into());
    }
    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client.request(method.parse().map_err(|_| "invalid method")?, url);
    for (k, v) in headers {
        req = req.header(k, v)
    }
    let mut response = req.body(body).send().await.map_err(|_| "request failed")?;
    let mut data = vec![];
    while let Some(chunk) = response.chunk().await.map_err(|_| "read failed")? {
        if data.len() + chunk.len() > 17 * 1024 * 1024 {
            return Err("response too large".into());
        }
        data.extend_from_slice(&chunk)
    }
    Ok(
        json!({"status":response.status().as_u16(),"data":data,"headers":response.headers().iter().filter_map(|(k,v)|Some((k.as_str(),v.to_str().ok()?))).collect::<HashMap<_,_>>()}),
    )
}
