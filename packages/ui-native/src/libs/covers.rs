use super::cover_batch::CoverBatch;
use gpui::{SharedUri, http_client::Url};
use reqwest::{Client, Response, redirect::Policy};
use std::{sync::Arc, time::Duration};
use tokio::{runtime::Runtime, sync::Semaphore};

// 与 RendererImageConstants.PlaylistPageTrackCoverSize 相同，同时用于 URL 和 store 文件键。
const COVER_SIZE: u16 = 37;
const MEDIUM_COVER_SIZE: u16 = 388;
fn cache_id(id: i64, size: u16) -> String {
    format!("netease_image_track_{id}_{size}__")
}

/// 作为 GPUI 的资源标识，绝不把本地 store 的凭证放进缓存键、日志或歌曲模型。
pub fn cover_uri(id: i64, raw: &str) -> Option<SharedUri> {
    sized_cover_uri(id, raw, COVER_SIZE)
}

/// Mini、托盘、Radio 和切歌通知的主封面共享 md 图片和缓存键，列表缩略图仍走 xs。
pub fn medium_cover_uri(id: i64, raw: &str) -> Option<SharedUri> {
    sized_cover_uri(id, raw, MEDIUM_COVER_SIZE)
}

fn sized_cover_uri(id: i64, raw: &str, size: u16) -> Option<SharedUri> {
    if !matches!(size, COVER_SIZE | MEDIUM_COVER_SIZE) {
        return None;
    }
    let mut source = Url::parse(raw).ok()?;
    if !matches!(source.scheme(), "http" | "https") || !is_cover(&source) {
        return None;
    }
    source.set_scheme("https").ok()?;
    source.set_query(Some(&format!("param={size}y{size}&type=webp")));
    source.set_fragment(None);
    let mut key = Url::parse(&format!("https://aira-cover.invalid/{id}")).ok()?;
    key.query_pairs_mut().append_pair("src", source.as_str());
    Some(key.to_string().into())
}
fn is_cover(source: &Url) -> bool {
    source
        .host_str()
        .is_some_and(|s| s == "music.126.net" || s.ends_with(".music.126.net"))
        && source.port().is_none()
        && source.username().is_empty()
        && source.password().is_none()
}

pub struct Covers {
    store: Option<(u16, String, CoverBatch)>,
    local: Client,
    slots: Semaphore,
}
impl Covers {
    pub fn new(runtime: &Runtime) -> anyhow::Result<Arc<Self>> {
        let port = std::env::var("AIRA_CACHE_PORT")
            .ok()
            .and_then(|s| s.parse().ok());
        let local = Client::builder()
            .no_proxy()
            .redirect(Policy::none())
            .timeout(Duration::from_secs(4))
            .build()?;
        let store = if let Some((port, token)) = port.zip(std::env::var("AIRA_CACHE_TOKEN").ok()) {
            let batch = CoverBatch::new(runtime, local.clone(), port, &token)?;
            Some((port, token, batch))
        } else {
            None
        };
        Ok(Arc::new(Self {
            local,
            store,
            slots: Semaphore::new(3),
        }))
    }
    pub async fn load(&self, key: &Url, fallback: Client) -> anyhow::Result<Response> {
        let id = key.path().trim_start_matches('/').parse::<i64>()?;
        let (_, src) = key
            .query_pairs()
            .find(|(k, _)| k == "src")
            .ok_or_else(|| anyhow::anyhow!("missing cover"))?;
        let src = Url::parse(&src)?;
        anyhow::ensure!(src.scheme() == "https" && is_cover(&src), "invalid cover");
        let size = match src.query() {
            Some("param=37y37&type=webp") => COVER_SIZE,
            Some("param=388y388&type=webp") => MEDIUM_COVER_SIZE,
            _ => anyhow::bail!("invalid cover size"),
        };
        let Some((port, token, batch)) = &self.store else {
            let _permit = self.slots.acquire().await?;
            return Ok(fallback.get(src).send().await?.error_for_status()?);
        };
        let cache_id = cache_id(id, size);
        // 先聚合整屏的检查，再限制图片读取并发，避免同一屏被信号量切成多次下载。
        batch.wait(cache_id.clone(), src).await?;
        let _permit = self.slots.acquire().await?;
        Ok(self
            .local
            .get(format!("http://127.0.0.1:{port}/api/read?id={cache_id}"))
            .header("Authorization", token)
            .send()
            .await?
            .error_for_status()?)
    }
}

#[test]
fn canonical_cover() {
    let uri = cover_uri(32, "http://p1.music.126.net/img.jpg?param=300y300").unwrap();
    let key = Url::parse(&uri).unwrap();
    assert_eq!(key.path(), "/32");
    assert_eq!(cache_id(32, COVER_SIZE), "netease_image_track_32_37__");
    assert_eq!(
        key.query_pairs().next().unwrap().1,
        "https://p1.music.126.net/img.jpg?param=37y37&type=webp"
    );
    assert!(cover_uri(32, "file:///etc/hosts").is_none());
    assert!(cover_uri(32, "https://music.126.net.example.net/1").is_none());
}

#[test]
fn player_and_notify_share_renderer_medium_cache() {
    let url = medium_cover_uri(32, "https://p1.music.126.net/image.jpg?param=37y37").unwrap();
    assert_eq!(
        cache_id(32, MEDIUM_COVER_SIZE),
        "netease_image_track_32_388__"
    );
    assert!(
        Url::parse(&url)
            .unwrap()
            .query_pairs()
            .any(|(_, v)| v.ends_with("?param=388y388&type=webp"))
    );
    assert!(sized_cover_uri(32, "https://music.126.net/user", 5000).is_none());
}
