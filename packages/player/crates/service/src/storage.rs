use crate::websocket::protocol::Quality;
use anyhow::Result;
use playlist::{History, Queue, QueueItem};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Clone, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SavedProfile {
    pub schema: u32,
    pub queue: Queue,
    pub history: History,
    pub current: Option<QueueItem>,
    pub position_ms: u64,
    pub volume: f32,
    pub muted: bool,
    pub device_id: Option<String>,
    pub preference: Quality,
    pub imported: bool,
}

impl Default for SavedProfile {
    fn default() -> Self {
        Self {
            schema: 1,
            queue: Queue::default(),
            history: History::default(),
            current: None,
            position_ms: 0,
            volume: 0.5,
            muted: false,
            device_id: None,
            preference: Quality::default(),
            imported: false,
        }
    }
}

impl SavedProfile {
    pub async fn load(dir: &Path, user: u64) -> Result<Self> {
        let bytes = match tokio::fs::read(profile_path(dir, user)).await {
            Ok(bytes) => bytes,
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(err) => return Err(err.into()),
        };
        let mut profile: Self = serde_json::from_slice(&bytes)?;
        anyhow::ensure!(profile.schema == 1, "不支持的播放记录版本");
        profile.queue.repair();
        profile.volume = profile.volume.clamp(0.0, 1.0);
        Ok(profile)
    }

    pub async fn store(&self, dir: &Path, user: u64) -> Result<()> {
        tokio::fs::create_dir_all(dir).await?;
        let path = profile_path(dir, user);
        let temporary = path.with_extension("tmp");
        // 同一控制循环串行写入，完成后才替换旧快照。播放地址和登录信息没有持久化字段。
        tokio::fs::write(&temporary, serde_json::to_vec(self)?).await?;
        tokio::fs::rename(temporary, path).await?;
        Ok(())
    }
}

fn profile_path(dir: &Path, user: u64) -> PathBuf {
    dir.join(format!("player-{user}.json"))
}
