// apps/desktop/src-tauri/src/assets.rs
use std::time::Duration;

/// Hosts of the asset bank's public-domain images (packages/ai/src/assets/bank.json).
const HOSTS: [&str; 4] = ["www.artic.edu", "images.metmuseum.org", "upload.wikimedia.org", "thumb.wikimedia.org"];
const MAX: usize = 20 * 1024 * 1024;

fn allowed(url: &reqwest::Url) -> bool {
    url.scheme() == "https" && url.host_str().is_some_and(|h| HOSTS.contains(&h))
}

/// GET one image from an asset-bank host; redirects may only stay on those hosts.
#[tauri::command]
pub async fn fetch_image(url: String) -> Result<tauri::ipc::Response, String> {
    let url = reqwest::Url::parse(&url).map_err(|_| "invalid image URL")?;
    if !allowed(&url) {
        return Err("not an asset bank image".into());
    }
    let client = reqwest::Client::builder()
        .user_agent("WorldStack/1.0 (tabletop world builder; asset bank)")
        .redirect(reqwest::redirect::Policy::custom(|a| {
            if a.previous().len() < 3 && allowed(a.url()) { a.follow() } else { a.stop() }
        }))
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    let mut res = client.get(url).send().await.map_err(|_| "Could not reach the image host")?;
    if !res.status().is_success() {
        return Err(format!("Image host error {}", res.status().as_u16()));
    }
    let image = res
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|t| t.starts_with("image/"));
    if !image {
        return Err("The host did not send an image".into());
    }
    let mut data = vec![];
    while let Some(chunk) = res.chunk().await.map_err(|_| "Download interrupted")? {
        if data.len() + chunk.len() > MAX {
            return Err("Image too large".into());
        }
        data.extend_from_slice(&chunk);
    }
    Ok(tauri::ipc::Response::new(data))
}
