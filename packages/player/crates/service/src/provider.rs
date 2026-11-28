use crate::websocket::protocol::{Account, Mode, Quality};
use anyhow::{Context, Result};
use player_core::{controller::AudioInput, source::SourceAudioFormatHint};
use playlist::{HistoryItem, OriginKind, QueueItem, TrackOrigin, TrackSummary};
use reqwest::{Client, Url, header};
use serde_json::{Value, json};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum ProviderError {
    #[error("歌曲暂不可播放")]
    Unavailable,
    #[error("网易云登录已过期")]
    Expired,
}

#[derive(Clone)]
pub struct Provider {
    client: Client,
    ncm: Url,
    store: Option<Url>,
    store_token: Option<String>,
}

pub struct Resolved {
    pub input: AudioInput,
    pub entry: QueueItem,
    pub quality: Quality,
    pub meta: Value,
    pub remote_url: Option<String>,
}

impl Provider {
    pub fn new(ncm: Url, store: Option<Url>, store_token: Option<String>) -> Result<Self> {
        Ok(Self {
            client: Client::builder()
                .connect_timeout(Duration::from_secs(5))
                .timeout(Duration::from_secs(15))
                .build()?,
            ncm,
            store,
            store_token,
        })
    }

    pub async fn resolve(
        &self,
        mut entry: QueueItem,
        account: &Account,
        preference: Quality,
        try_cache: bool,
    ) -> Result<Resolved> {
        let id = entry.track_id;
        let user = account.user_id;
        let metadata_key = format!("netease_tracks_v2_{id}_{user}");
        let resolved_key = resolve_key(id, preference, user);
        let info = match self.read_object(&metadata_key).await {
            Some(value) => value,
            None => {
                let response = self
                    .ncm(account, "song/detail", &[("ids", id.to_string())])
                    .await?;
                let track = response["songs"][0].clone();
                if track.is_null() {
                    return Err(ProviderError::Unavailable.into());
                }
                let value = json!({ "track": track, "privilege": response["privileges"][0] });
                let provider = self.clone();
                let cached = value.clone();
                tokio::spawn(
                    async move { provider.save_objects(vec![(metadata_key, cached)]).await },
                );
                value
            }
        };
        let track = &info["track"];
        let privilege = &info["privilege"];
        let fee = track["fee"].as_u64().unwrap_or(0);
        let privilege_fee = privilege["fee"].as_u64().unwrap_or(0);
        let playable = privilege["pl"].as_u64().is_some_and(|rate| rate > 0)
            || account.cookie.is_some() && privilege["cs"].as_bool() == Some(true);
        let purchased_download_only = account.cookie.is_some()
            && privilege["pl"].as_u64() == Some(0)
            && privilege["playMaxbr"].as_u64().unwrap_or(0) == 0
            && privilege["dl"].as_u64().is_some_and(|rate| rate > 0);
        if !playable
            && (purchased_download_only
                || fee == 4
                || privilege_fee == 4
                || ((fee == 1 || privilege_fee == 1) && !account.vip)
                || privilege["st"].as_i64().is_some_and(|st| st < 0)
                || !track["noCopyrightRcmd"].is_null())
        {
            return Err(ProviderError::Unavailable.into());
        }
        entry.summary = Some(summary(track));
        let mut quality = choose_quality(track, preference, account.vip);
        if try_cache {
            let cached = self
                .read_object(&resolved_key)
                .await
                .and_then(|value| serde_json::from_value::<Quality>(value).ok())
                .unwrap_or(quality);
            let audio_id = audio_key(id, cached, user);
            let meta_id = meta_key(id, cached, user);
            let (source, metadata) =
                tokio::join!(self.check_audio(&audio_id), self.read_object(&meta_id));
            if let (Some(source), Some(metadata)) = (source, metadata) {
                let meta = metadata["meta"].clone();
                return Ok(Resolved {
                    input: http_input(source, &meta),
                    entry,
                    quality: cached,
                    meta,
                    remote_url: None,
                });
            }
        }

        let response = self
            .ncm(
                account,
                "song/url/v1",
                &[
                    ("id", id.to_string()),
                    ("level", quality.level().into()),
                    ("unblock", "false".into()),
                ],
            )
            .await?;
        let meta = response["data"][0].clone();
        let source = secure_music_url(
            meta["url"]
                .as_str()
                .filter(|url| !url.is_empty())
                .ok_or(ProviderError::Unavailable)?,
        )?;
        quality = meta["level"]
            .as_str()
            .and_then(Quality::from_level)
            .or_else(|| {
                let br = meta["br"].as_u64()?;
                available_qualities(track, account.vip).find_map(|(quality, key)| {
                    (track[key]["br"].as_u64() == Some(br)).then_some(quality)
                })
            })
            .unwrap_or(Quality::Exhigh);
        let remote_url = Some(source.to_string());
        Ok(Resolved {
            input: http_input(source, &meta),
            entry,
            quality,
            meta,
            remote_url,
        })
    }

    pub async fn recommendations(
        &self,
        account: &Account,
        mode: Mode,
        seed: Option<u64>,
        playlist: Option<u64>,
    ) -> Result<Vec<QueueItem>> {
        let (data, kind) = match mode {
            Mode::Fm => (
                self.ncm(
                    account,
                    "personal_fm",
                    &[("timestamp", now_ms().to_string())],
                )
                .await?,
                OriginKind::Fm,
            ),
            Mode::Intelligence => (
                self.ncm(
                    account,
                    "playmode/intelligence/list",
                    &[
                        ("id", seed.context("心动模式需要当前歌曲")?.to_string()),
                        (
                            "pid",
                            playlist.context("心动模式需要喜欢的歌单")?.to_string(),
                        ),
                    ],
                )
                .await?,
                OriginKind::Intelligence,
            ),
            Mode::Normal => return Ok(Vec::new()),
        };
        Ok(data["data"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|item| {
                let track_id = item["id"].as_u64()?;
                let summary = item["name"].as_str().map(|_| summary(item));
                Some(QueueItem {
                    track_id,
                    origin: TrackOrigin {
                        kind,
                        source_id: None,
                    },
                    summary,
                })
            })
            .collect())
    }

    pub async fn dislike(&self, account: &Account, id: u64) -> Result<()> {
        self.ncm(
            account,
            "fm/trash",
            &[("id", id.to_string()), ("timestamp", now_ms().to_string())],
        )
        .await?;
        Ok(())
    }

    pub async fn scrobble(&self, account: &Account, item: &HistoryItem) -> Result<()> {
        if account.cookie.is_none() {
            return Ok(());
        }
        let id = item.track.track_id;
        let source = match item.track.origin.kind {
            OriginKind::Album | OriginKind::Playlist => item.track.origin.source_id.unwrap_or(id),
            _ => id,
        };
        self.ncm(
            account,
            "scrobble/v1",
            &[
                ("id", id.to_string()),
                ("sourceid", source.to_string()),
                ("time", (item.played_ms / 1000).to_string()),
                (
                    "name",
                    item.track
                        .summary
                        .as_ref()
                        .map_or(String::new(), |track| track.name.clone()),
                ),
                ("timestamp", item.played_at_ms.to_string()),
            ],
        )
        .await?;
        Ok(())
    }

    pub async fn submit_position(
        &self,
        account: &Account,
        id: u64,
        position_ms: u64,
        session: String,
    ) -> Result<()> {
        if account.cookie.is_none() {
            return Ok(());
        }
        self.ncm(
            account,
            "relay/play/state/submit",
            &[
                ("id", id.to_string()),
                ("progress", (position_ms / 1000).to_string()),
                ("sessionId", session),
                ("timestamp", now_ms().to_string()),
            ],
        )
        .await?;
        Ok(())
    }

    pub async fn cache_audio(
        &self,
        entry: QueueItem,
        quality: Quality,
        preference: Quality,
        user: u64,
        url: String,
        meta: Value,
    ) {
        let Some(request) = self.store_request("api/save/url") else {
            return;
        };
        let id = entry.track_id;
        let saved = request
            .json(&json!({
                "method": "GET",
                "items": [{"id": audio_key(id, quality, user), "url": url, "category": 3}]
            }))
            .send()
            .await
            .and_then(reqwest::Response::error_for_status);
        if saved.is_ok() {
            self.save_objects(vec![
                (
                    meta_key(id, quality, user),
                    json!({ "id": id, "quality": quality, "url": url, "meta": meta }),
                ),
                (resolve_key(id, preference, user), json!(quality)),
            ])
            .await;
        }
    }

    async fn ncm(&self, account: &Account, path: &str, params: &[(&str, String)]) -> Result<Value> {
        let mut request = self.client.get(self.ncm.join(path)?).query(params);
        if let Some(cookie) = &account.cookie {
            let mut cookie = header::HeaderValue::from_str(cookie).context("无效的登录凭据")?;
            cookie.set_sensitive(true);
            request = request.header(header::COOKIE, cookie);
        }
        let response = request.send().await.map_err(reqwest::Error::without_url)?;
        if matches!(response.status().as_u16(), 301 | 401) {
            return Err(ProviderError::Expired.into());
        }
        let result: Value = response
            .error_for_status()
            .map_err(reqwest::Error::without_url)?
            .json()
            .await
            .map_err(reqwest::Error::without_url)?;
        match result["code"].as_i64() {
            Some(301) => Err(ProviderError::Expired.into()),
            Some(code) if code != 200 => anyhow::bail!("网易云请求失败（{code}）"),
            _ => Ok(result),
        }
    }

    fn store_request(&self, path: &str) -> Option<reqwest::RequestBuilder> {
        Some(
            self.client
                .post(self.store.as_ref()?.join(path).ok()?)
                .header(header::AUTHORIZATION, self.store_token.as_deref()?),
        )
    }

    async fn read_object(&self, id: &str) -> Option<Value> {
        let response: Value = self
            .store_request("api/read/json")?
            .json(&json!({ "ids": [id] }))
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?
            .json()
            .await
            .ok()?;
        serde_json::from_str(response["data"][0].as_str()?).ok()
    }

    async fn save_objects(&self, items: Vec<(String, Value)>) {
        if let Some(request) = self.store_request("api/save/json") {
            let items = items
                .into_iter()
                .map(|(id, value)| json!({"id": id, "data": value.to_string(), "update": true}))
                .collect::<Vec<_>>();
            let _ = request.json(&json!({ "items": items })).send().await;
        }
    }

    async fn check_audio(&self, id: &str) -> Option<Url> {
        let result: Value = self
            .store_request("api/check/readonly")?
            .json(&json!({ "items": [{ "id": id }] }))
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?
            .json()
            .await
            .ok()?;
        if result["data"][0]["ok"].as_bool() != Some(true) {
            return None;
        }
        let index = &result["data"][0]["idx"]["id"];
        let id = index
            .as_str()
            .map(str::to_owned)
            .or_else(|| index.as_u64().map(|id| id.to_string()))?;
        self.cache_url(&id)
    }

    pub fn cache_url(&self, id: &str) -> Option<Url> {
        let mut url = self.store.as_ref()?.join("api/read").ok()?;
        url.query_pairs_mut()
            .append_pair("id", id)
            .append_pair("key", self.store_token.as_deref()?);
        Some(url)
    }
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn http_input(url: Url, meta: &Value) -> AudioInput {
    AudioInput::Http {
        url: url.into(),
        headers: Vec::new(),
        format_hint: meta["type"]
            .as_str()
            .map(|extension| SourceAudioFormatHint {
                extension: Some(extension.into()),
                mime: None,
            }),
    }
}

fn available_qualities(track: &Value, vip: bool) -> impl Iterator<Item = (Quality, &'static str)> {
    [
        (Quality::Hires, "hr"),
        (Quality::Lossless, "sq"),
        (Quality::Exhigh, "h"),
        (Quality::Higher, "m"),
        (Quality::Standard, "l"),
    ]
    .into_iter()
    .filter(move |(quality, key)| {
        !track[*key].is_null() && (vip || !matches!(quality, Quality::Hires | Quality::Lossless))
    })
}

fn choose_quality(track: &Value, preference: Quality, vip: bool) -> Quality {
    let mut available = available_qualities(track, vip).peekable();
    let fallback = available
        .peek()
        .map_or(Quality::Exhigh, |(quality, _)| *quality);
    available
        .find_map(|(quality, _)| (quality == preference).then_some(quality))
        .unwrap_or(fallback)
}

fn secure_music_url(url: &str) -> Result<Url> {
    let mut url = Url::parse(url).context("无效的音源地址")?;
    anyhow::ensure!(matches!(url.scheme(), "http" | "https"), "不支持的音源协议");
    if url.scheme() == "http"
        && url
            .host_str()
            .is_some_and(|host| host.ends_with(".music.126.net"))
    {
        let _ = url.set_scheme("https");
    }
    Ok(url)
}

fn summary(track: &Value) -> TrackSummary {
    TrackSummary {
        name: track["name"].as_str().unwrap_or_default().into(),
        artists: track["ar"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|artist| artist["name"].as_str().map(str::to_owned))
            .collect(),
        album: track["al"]["name"].as_str().unwrap_or_default().into(),
        duration_ms: track["dt"].as_u64().unwrap_or(0),
        cover_url: track["al"]["picUrl"]
            .as_str()
            .and_then(|url| secure_music_url(url).ok())
            .map(Into::into),
    }
}

fn audio_key(id: u64, quality: Quality, user: u64) -> String {
    format!("netease_audio_{id}_{}_{user}", quality.label())
}

fn meta_key(id: u64, quality: Quality, user: u64) -> String {
    format!("netease_audio_meta_{id}_{}_{user}", quality.label())
}

fn resolve_key(id: u64, quality: Quality, user: u64) -> String {
    format!("netease_audio_resolve_{id}_{}_{user}", quality.label())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chooses_preference_then_highest_available_quality() {
        let track = json!({"hr": {}, "sq": {}, "h": {}, "l": {}});
        assert_eq!(
            choose_quality(&track, Quality::Hires, false),
            Quality::Exhigh
        );
        assert_eq!(
            choose_quality(&track, Quality::Standard, true),
            Quality::Standard
        );
        assert_eq!(
            choose_quality(&track, Quality::Higher, true),
            Quality::Hires
        );
    }
}
