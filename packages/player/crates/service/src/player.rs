use crate::{
    cover::{Covers, ImageColors},
    provider::{Provider, ProviderError, Resolved, now_ms},
    storage::SavedProfile,
    websocket::protocol::{Account, Command, Mode, Quality},
};
use anyhow::{Context, Result, ensure};
use player_core::controller::{AudioCommand, AudioEngine, PlaybackSnapshot, PlaybackState};
use playlist::{History, HistoryItem, Queue, QueueItem, RepeatMode};
use rand::RngExt;
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    future::pending,
    path::PathBuf,
    sync::Arc,
    time::{Duration, Instant},
};
use tokio::{
    sync::{mpsc, oneshot, watch},
    task::JoinHandle,
    time,
};
use tokio_util::sync::CancellationToken;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    #[default]
    Idle,
    Loading,
    Ready,
    Buffering,
    Playing,
    Paused,
    Seeking,
    Ended,
    Error,
}

impl From<PlaybackState> for Status {
    fn from(state: PlaybackState) -> Self {
        match state {
            PlaybackState::Idle => Self::Idle,
            PlaybackState::Loading => Self::Loading,
            PlaybackState::Ready => Self::Ready,
            PlaybackState::Buffering => Self::Buffering,
            PlaybackState::Playing => Self::Playing,
            PlaybackState::Paused => Self::Paused,
            PlaybackState::Seeking => Self::Seeking,
            PlaybackState::Ended => Self::Ended,
            PlaybackState::Error => Self::Error,
        }
    }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Transport {
    pub status: Status,
    pub session_id: Option<u64>,
    pub position_ms: u64,
    pub duration_ms: Option<u64>,
    pub buffered_ms: u64,
    pub played_ms: u64,
    pub seekable: bool,
    /// 当前音源来自本地缓存，整段音频都可用
    pub cached: bool,
    pub error: Option<String>,
    pub seek_version: u64,
    pub ended_session_id: Option<u64>,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub queue: Arc<Queue>,
    pub history: Arc<History>,
    pub current: Option<QueueItem>,
    pub transport: Transport,
    pub volume: f32,
    pub muted: bool,
    pub device_id: Option<String>,
    pub quality: Option<Quality>,
    pub preference: Quality,
    pub user_id: u64,
    pub mode: Mode,
    pub colors: Option<Arc<ImageColors>>,
    pub lyric: Option<Arc<Value>>,
}

pub struct Request {
    pub command: Command,
    pub reply: oneshot::Sender<Result<Value>>,
}

pub struct Player {
    pub requests: mpsc::Sender<Request>,
    pub view: watch::Receiver<Arc<View>>,
    pub engine: AudioEngine,
    pub done: JoinHandle<()>,
}

pub async fn start(
    provider: Provider,
    covers: Arc<Covers>,
    dir: PathBuf,
    shutdown: CancellationToken,
) -> Result<Player> {
    let engine = AudioEngine::new()?;
    let profile = SavedProfile::load(&dir, 0).await?;
    let view = from_profile(&profile, 0);
    let (view_tx, view_rx) = watch::channel(Arc::new(view.clone()));
    let (requests, request_rx) = mpsc::channel(64);
    let mut actor = Actor {
        provider,
        covers,
        dir,
        engine: engine.clone(),
        view,
        view_tx,
        account: Account::default(),
        imported: profile.imported,
        desired_play: false,
        session: None,
        resolution: None,
        recommendation: None,
        cover: None,
        normal_queue: None,
        recommendation_playlist: None,
        recommendation_time: None,
        waiting_for_recommendations: false,
        mode_before_recommendations: None,
        initial_seek: None,
        seek_in_progress: false,
        saved_at: Instant::now(),
        dirty: false,
        retry_available: false,
        active: None,
        report_at: None,
    };
    actor.apply_preferences().await?;
    actor.request_cover();
    let done = tokio::spawn(actor.run(request_rx, shutdown));
    Ok(Player {
        requests,
        view: view_rx,
        engine,
        done,
    })
}

fn from_profile(profile: &SavedProfile, user_id: u64) -> View {
    // 队列可以只包含 ID。恢复时优先使用上次解析的当前项摘要，色板与封面可直接加载。
    let current = profile.queue.current_id().and_then(|id| {
        profile
            .current
            .as_ref()
            .filter(|item| item.track_id == id)
            .or_else(|| profile.queue.entry(id))
            .cloned()
    });
    let transport = Transport {
        status: if current.is_some() {
            Status::Paused
        } else {
            Status::Idle
        },
        duration_ms: current
            .as_ref()
            .and_then(|item| item.summary.as_ref())
            .map(|s| s.duration_ms),
        position_ms: profile.position_ms,
        ..Transport::default()
    };
    View {
        queue: Arc::new(profile.queue.clone()),
        history: Arc::new(profile.history.clone()),
        current,
        transport,
        volume: profile.volume,
        muted: profile.muted,
        device_id: profile.device_id.clone(),
        quality: None,
        preference: profile.preference,
        user_id,
        mode: Mode::Normal,
        colors: None,
        lyric: None,
    }
}

struct Active {
    url_to_cache: Option<String>,
    /// 本次播放使用的是本地缓存，而不是远程地址
    cached: bool,
    meta: Value,
    quality: Quality,
    preference: Quality,
    ncm_session: String,
}

struct Actor {
    provider: Provider,
    covers: Arc<Covers>,
    dir: PathBuf,
    engine: AudioEngine,
    view: View,
    view_tx: watch::Sender<Arc<View>>,
    account: Account,
    imported: bool,
    desired_play: bool,
    session: Option<u64>,
    resolution: Option<JoinHandle<Result<Resolved>>>,
    recommendation: Option<JoinHandle<Result<Vec<QueueItem>>>>,
    cover: Option<JoinHandle<Result<Arc<ImageColors>>>>,
    normal_queue: Option<(Arc<Queue>, u64)>,
    recommendation_playlist: Option<u64>,
    recommendation_time: Option<Instant>,
    waiting_for_recommendations: bool,
    mode_before_recommendations: Option<Mode>,
    initial_seek: Option<u64>,
    seek_in_progress: bool,
    saved_at: Instant,
    dirty: bool,
    retry_available: bool,
    active: Option<Active>,
    report_at: Option<Instant>,
}

impl Actor {
    async fn run(mut self, mut requests: mpsc::Receiver<Request>, shutdown: CancellationToken) {
        let mut tick = time::interval(Duration::from_millis(40));
        tick.set_missed_tick_behavior(time::MissedTickBehavior::Skip);
        loop {
            tokio::select! {
                _ = shutdown.cancelled() => break,
                request = requests.recv() => {
                    let Some(request) = request else { break };
                    let result = self.command(request.command).await;
                    self.publish();
                    let _ = request.reply.send(result);
                }
                result = completion(&mut self.resolution) => {
                    self.resolution = None;
                    if let Err(error) = self.load(result).await { self.fail(error); }
                    self.publish();
                }
                result = completion(&mut self.recommendation) => {
                    self.recommendation = None;
                    if let Err(error) = self.append_recommendations(result).await {
                        if let Some(previous) = self.mode_before_recommendations.take() {
                            self.view.mode = previous;
                            self.waiting_for_recommendations = false;
                            if previous == Mode::Normal {
                                self.normal_queue = None;
                            }
                            self.view.transport.error = Some(error.to_string());
                        } else if self.waiting_for_recommendations {
                            self.waiting_for_recommendations = false;
                            self.fail(error);
                        } else {
                            tracing::warn!(%error, "could not replenish playback queue");
                        }
                    }
                    self.publish();
                }
                result = completion(&mut self.cover) => {
                    self.cover = None;
                    self.view.colors = result.ok();
                    self.publish();
                }
                _ = tick.tick() => {
                    if let Err(error) = self.tick().await {
                        self.fail(error);
                        self.publish();
                    }
                    if self.dirty && self.saved_at.elapsed() >= Duration::from_secs(2) {
                        self.persist().await;
                    }
                }
            }
        }
        let restored_position = self.view.transport.position_ms;
        self.cancel_background();
        self.finish_track().await;
        if self.view.queue.current_id().is_some() && self.view.transport.position_ms == 0 {
            self.view.transport.position_ms = restored_position;
        }
        self.persist().await;
    }

    async fn command(&mut self, command: Command) -> Result<Value> {
        match command {
            Command::Play => self.play().await?,
            Command::Pause => self.pause().await?,
            Command::Toggle => {
                if self.desired_play {
                    self.pause().await?;
                } else {
                    self.play().await?;
                }
            }
            Command::Stop => {
                self.cancel_selection();
                self.finish_track().await;
                self.reset_transport(Status::Idle, 0);
                self.desired_play = false;
            }
            Command::Next => self.advance(false, false).await?,
            Command::Previous => self.advance(true, false).await?,
            Command::Seek {
                position_ms,
                session_id,
                play,
            } => {
                ensure!(
                    session_id.is_none() || session_id == self.session,
                    "播放会话已切换"
                );
                if self.resolution.is_some()
                    || self.session.is_some()
                        && self.engine.snapshot().state == PlaybackState::Loading
                {
                    self.initial_seek = Some(position_ms);
                    self.desired_play |= play;
                } else if self.session.is_none() {
                    if self.view.current.is_some() {
                        self.view.transport.position_ms = self
                            .view
                            .transport
                            .duration_ms
                            .map_or(position_ms, |duration| position_ms.min(duration));
                        if play {
                            self.play().await?;
                        }
                    }
                } else {
                    self.seek(position_ms).await?;
                    if play {
                        self.play().await?;
                    }
                }
            }
            Command::Volume { volume } => {
                ensure!(volume.is_finite(), "音量无效");
                let volume = volume.clamp(0.0, 1.0);
                let muted = self.view.muted && volume == 0.0;
                self.set_volume(volume, muted).await?;
            }
            Command::VolumeStep { delta } => {
                ensure!(delta.is_finite(), "音量无效");
                let volume = (self.view.volume + delta).clamp(0.0, 1.0);
                self.set_volume(volume, false).await?;
            }
            Command::MuteToggle => self.set_volume(self.view.volume, !self.view.muted).await?,
            Command::Mute { muted } => self.set_volume(self.view.volume, muted).await?,
            Command::OutputDevice { device_id } => {
                self.engine
                    .execute(AudioCommand::SetOutputDevice {
                        device_id: device_id.clone(),
                    })
                    .await?;
                self.view.device_id = device_id;
            }
            Command::QueueReplace {
                entries,
                track_id,
                mark_id,
                play,
            } => {
                if self.view.mode != Mode::Normal
                    && entries.iter().any(|entry| !self.mode_owns(entry))
                {
                    self.leave_recommendations();
                }
                if !self.view.queue.same(&entries) {
                    Arc::make_mut(&mut self.view.queue).replace(entries, track_id, mark_id);
                }
                self.select(track_id, play).await?;
            }
            Command::QueueSelect { track_id, play } => self.select(Some(track_id), play).await?,
            Command::QueueAdd {
                entry,
                position,
                play,
            } => {
                let id = entry.track_id;
                Arc::make_mut(&mut self.view.queue).add(entry, position);
                if play {
                    self.select(Some(id), true).await?;
                }
            }
            Command::QueueAddList { entries } => {
                Arc::make_mut(&mut self.view.queue).add_list(entries)
            }
            Command::QueueRemove { track_id } => self.remove(track_id).await?,
            Command::QueueClear => {
                Arc::make_mut(&mut self.view.queue).clear();
                self.select(None, false).await?;
            }
            Command::Repeat { mode } => Arc::make_mut(&mut self.view.queue).set_repeat(mode),
            Command::RepeatCycle => {
                let mode = match self.view.queue.repeat() {
                    RepeatMode::Off => RepeatMode::One,
                    RepeatMode::One => RepeatMode::All,
                    RepeatMode::All => RepeatMode::Off,
                };
                Arc::make_mut(&mut self.view.queue).set_repeat(mode);
            }
            Command::Shuffle { enabled } => {
                if self.view.mode == Mode::Normal {
                    Arc::make_mut(&mut self.view.queue).set_shuffle(enabled);
                }
            }
            Command::ShuffleToggle => {
                if self.view.mode == Mode::Normal {
                    let enabled = !self.view.queue.shuffle();
                    Arc::make_mut(&mut self.view.queue).set_shuffle(enabled);
                }
            }
            Command::Mode { mode, playlist_id } => self.set_mode(mode, playlist_id).await?,
            Command::FmDislike => {
                ensure!(self.view.mode == Mode::Fm, "当前未开启私人 FM");
                if let Some(id) = self.view.queue.current_id() {
                    let provider = self.provider.clone();
                    let account = self.account.clone();
                    tokio::spawn(async move {
                        if let Err(error) = provider.dislike(&account, id).await {
                            tracing::warn!(%error, "FM dislike failed");
                        }
                    });
                    self.remove(id).await?;
                }
            }
            Command::HistoryRemove { track_id } => {
                Arc::make_mut(&mut self.view.history).remove(track_id)
            }
            Command::HistoryClear => Arc::make_mut(&mut self.view.history).clear(),
            Command::Account { account } => self.set_account(account).await?,
            Command::Quality { preference } => self.view.preference = preference,
            Command::ImportLegacy {
                mut queue,
                history,
                position_ms,
                volume,
            } => {
                if self.imported
                    || !self.view.queue.entries().is_empty()
                    || !self.view.history.list.is_empty()
                {
                    return Ok(json!(false));
                }
                ensure!(volume.is_finite(), "音量无效");
                queue.repair();
                self.set_volume(volume.clamp(0.0, 1.0), false).await?;
                self.view.lyric = None;
                self.view.current = queue.current_id().and_then(|id| queue.entry(id)).cloned();
                self.view.queue = Arc::new(queue);
                self.view.history = Arc::new(history);
                self.reset_transport(
                    if self.view.current.is_some() {
                        Status::Paused
                    } else {
                        Status::Idle
                    },
                    position_ms,
                );
                self.request_cover();
                self.imported = true;
            }
            Command::Lyrics {
                track_id,
                lyric,
                replace,
            } => {
                // 歌词由客户端既有的本地 TTML / 网易云解析器生成。这里只保留当前曲的播放时间轴。
                if self
                    .view
                    .current
                    .as_ref()
                    .is_some_and(|track| track.track_id == track_id)
                    && (replace || self.view.lyric.is_none())
                {
                    ensure!(
                        lyric["data"].is_array()
                            && lyric["id"].as_u64().is_none_or(|id| id == track_id),
                        "无效的播放歌词"
                    );
                    self.view.lyric = Some(Arc::new(*lyric));
                }
                return Ok(Value::Null);
            }
            Command::Devices | Command::Spectrum { .. } | Command::Palette { .. } => {
                anyhow::bail!("连接命令不能发送到播放器");
            }
        }
        self.dirty = true;
        Ok(Value::Null)
    }

    async fn play(&mut self) -> Result<()> {
        self.desired_play = true;
        if self.resolution.is_some() || self.initial_seek.is_some() && self.session.is_some() {
            return Ok(());
        }
        if self.session.is_some() {
            self.engine.execute(AudioCommand::Play).await?;
            return Ok(());
        }
        let next = self.view.current.clone().or_else(|| {
            self.view
                .queue
                .order()
                .first()
                .and_then(|&id| self.view.queue.entry(id))
                .cloned()
        });
        if let Some(next) = next {
            let position = if self.view.transport.status == Status::Ended {
                0
            } else {
                self.view.transport.position_ms
            };
            self.start_selection(vec![next], true, position, true, true)
                .await;
        }
        Ok(())
    }

    async fn pause(&mut self) -> Result<()> {
        if self.session.is_some() {
            self.engine.execute(AudioCommand::Pause).await?;
            self.view.transport.status = self.engine.snapshot().state.into();
        }
        self.desired_play = false;
        Ok(())
    }

    async fn seek(&mut self, position_ms: u64) -> Result<()> {
        let core = self.engine.snapshot();
        let target = core
            .duration
            .map_or(position_ms, |duration| position_ms.min(ms(duration)));
        self.engine
            .execute(AudioCommand::Seek {
                position: Duration::from_millis(target),
            })
            .await?;
        self.view.transport.status = Status::Seeking;
        self.seek_in_progress = true;
        Ok(())
    }

    async fn set_volume(&mut self, volume: f32, muted: bool) -> Result<()> {
        self.engine
            .execute(AudioCommand::SetVolume {
                volume: if muted { 0.0 } else { volume },
            })
            .await?;
        self.view.volume = volume;
        self.view.muted = muted;
        Ok(())
    }

    async fn apply_preferences(&mut self) -> Result<()> {
        self.set_volume(self.view.volume, self.view.muted).await?;
        if self.view.device_id.is_some() {
            if self
                .engine
                .execute(AudioCommand::SetOutputDevice {
                    device_id: self.view.device_id.clone(),
                })
                .await
                .is_err()
            {
                self.view.device_id = None;
                self.engine
                    .execute(AudioCommand::SetOutputDevice { device_id: None })
                    .await?;
            }
        } else {
            self.engine
                .execute(AudioCommand::SetOutputDevice { device_id: None })
                .await?;
        }
        Ok(())
    }

    async fn set_account(&mut self, account: Account) -> Result<()> {
        if self.account.user_id != account.user_id {
            let profile = SavedProfile::load(&self.dir, account.user_id).await?;
            self.cancel_background();
            self.finish_track().await;
            self.persist().await;
            self.view = from_profile(&profile, account.user_id);
            self.imported = profile.imported;
            self.normal_queue = None;
            self.desired_play = false;
            self.request_cover();
            self.apply_preferences().await?;
        } else if self.account.cookie != account.cookie || self.account.vip != account.vip {
            self.account = account.clone();
            if self.resolution.is_some()
                && let Some(item) = self.view.current.clone()
            {
                self.start_selection(
                    vec![item],
                    self.desired_play,
                    self.initial_seek.unwrap_or(0),
                    true,
                    true,
                )
                .await;
            }
        }
        self.account = account;
        Ok(())
    }

    async fn select(&mut self, id: Option<u64>, play: bool) -> Result<()> {
        ensure!(
            Arc::make_mut(&mut self.view.queue).select(id),
            "队列里没有这首歌"
        );
        if let Some(id) = id {
            let entry = self.view.queue.entry(id).context("找不到队列项")?.clone();
            if self.view.mode != Mode::Normal && !self.mode_owns(&entry) {
                self.leave_recommendations();
            }
            if let Some(item) = self
                .view
                .current
                .as_mut()
                .filter(|item| item.track_id == id)
            {
                item.origin = entry.origin;
                if play {
                    self.play().await?;
                }
            } else {
                self.start_selection(vec![entry], play, 0, true, true).await;
            }
        } else {
            self.cancel_selection();
            self.finish_track().await;
            self.view.current = None;
            self.view.lyric = None;
            self.view.colors = None;
            self.view.quality = None;
            self.reset_transport(Status::Idle, 0);
            self.desired_play = false;
        }
        Ok(())
    }

    async fn remove(&mut self, id: u64) -> Result<()> {
        let current = self.view.queue.current_id();
        if Arc::make_mut(&mut self.view.queue).remove(id) && current == Some(id) {
            self.select(self.view.queue.current_id(), true).await?;
        }
        Ok(())
    }

    async fn advance(&mut self, previous: bool, natural_end: bool) -> Result<()> {
        let current = self.view.queue.current_id();
        let items = self
            .view
            .queue
            .candidates(previous, natural_end)
            .into_iter()
            .filter(|&id| natural_end || Some(id) != current)
            .filter_map(|id| self.view.queue.entry(id).cloned())
            .collect::<Vec<_>>();
        if items.is_empty() {
            if !previous && self.view.mode != Mode::Normal {
                if natural_end {
                    self.finish_track().await;
                }
                self.waiting_for_recommendations = true;
                self.request_recommendations();
                return Ok(());
            }
            if !natural_end && self.view.queue.repeat() == RepeatMode::All && current.is_some() {
                return Ok(());
            }
            self.cancel_selection();
            self.finish_track().await;
            let target = if natural_end {
                Status::Ended
            } else {
                Status::Idle
            };
            self.view.transport.status = target;
            self.view.transport.session_id = None;
            if !natural_end {
                self.view.transport.position_ms = 0;
            }
            self.desired_play = false;
            Arc::make_mut(&mut self.view.queue).select(None);
            return Ok(());
        }
        self.start_selection(items, true, 0, true, true).await;
        Ok(())
    }

    async fn start_selection(
        &mut self,
        items: Vec<QueueItem>,
        play: bool,
        position: u64,
        cache: bool,
        retry: bool,
    ) {
        self.cancel_selection();
        self.finish_track().await;
        let Some(first) = items.first() else {
            return;
        };
        Arc::make_mut(&mut self.view.queue).select(Some(first.track_id));
        if self
            .view
            .current
            .as_ref()
            .is_none_or(|track| track.track_id != first.track_id)
        {
            self.view.lyric = None;
        }
        self.view.current = Some(first.clone());
        self.view.quality = None;
        self.view.colors = None;
        self.reset_transport(Status::Loading, position);
        self.desired_play = play;
        self.initial_seek = (position > 0).then_some(position);
        self.retry_available = retry;
        self.request_cover();

        let provider = self.provider.clone();
        let account = self.account.clone();
        let preference = self.view.preference;
        self.resolution = Some(tokio::spawn(async move {
            // 仅跳过确认不可播放的曲目。断网、登陆过期等错误保留给 UI，避免扫完整个歌单。
            for item in items {
                match provider.resolve(item, &account, preference, cache).await {
                    Err(error)
                        if matches!(error.downcast_ref(), Some(ProviderError::Unavailable)) => {}
                    result => return result,
                }
            }
            Err(ProviderError::Unavailable.into())
        }));
        self.dirty = true;
    }

    async fn load(&mut self, result: Result<Resolved>) -> Result<()> {
        let resolved = result?;
        let id = resolved.entry.track_id;
        Arc::make_mut(&mut self.view.queue).select(Some(id));
        let cover_changed = self
            .view
            .current
            .as_ref()
            .and_then(|item| item.summary.as_ref())
            .and_then(|summary| summary.cover_url.as_ref())
            != resolved
                .entry
                .summary
                .as_ref()
                .and_then(|summary| summary.cover_url.as_ref());
        if self
            .view
            .current
            .as_ref()
            .is_none_or(|track| track.track_id != id)
        {
            self.view.lyric = None;
        }
        self.view.current = Some(resolved.entry);
        self.view.quality = Some(resolved.quality);
        self.active = Some(Active {
            cached: resolved.remote_url.is_none(),
            url_to_cache: resolved.remote_url,
            meta: resolved.meta,
            quality: resolved.quality,
            preference: self.view.preference,
            ncm_session: ncm_session(),
        });
        self.report_at = None;
        if cover_changed {
            self.request_cover();
        }
        self.engine
            .execute(AudioCommand::Load {
                input: resolved.input,
            })
            .await?;
        self.session = self.engine.snapshot().session_id;
        if self.initial_seek.is_none() && self.desired_play {
            self.engine.execute(AudioCommand::Play).await?;
        }
        self.dirty = true;
        Ok(())
    }

    async fn finish_track(&mut self) {
        let Some(session) = self.session.take() else {
            return;
        };
        // 暂停命令返回前已同步设备进度。用累计消费时长结算，Seek 的跳跃不会进入听歌记录。
        let _ = self.engine.execute(AudioCommand::Pause).await;
        let core = self.engine.snapshot();
        if core.session_id == Some(session) {
            self.view.transport.position_ms = ms(core.position);
            if let Some(track) = self.view.current.clone() {
                let item = HistoryItem {
                    track,
                    played_ms: ms(core.played),
                    played_at_ms: now_ms(),
                };
                if Arc::make_mut(&mut self.view.history).record(item.clone()) {
                    let provider = self.provider.clone();
                    let account = self.account.clone();
                    tokio::spawn(async move {
                        if let Err(error) = provider.scrobble(&account, &item).await {
                            tracing::warn!(%error, "could not report listening history");
                        }
                    });
                }
            }
        }
        let _ = self.engine.execute(AudioCommand::Stop).await;
        self.active = None;
        self.dirty = true;
    }

    async fn tick(&mut self) -> Result<()> {
        let core = self.engine.snapshot();
        if self.session.is_some() && core.session_id == self.session {
            if core.state == PlaybackState::Error {
                // 缓存损坏或临时地址失效时，重新获取一次在线音源，再恢复到原位。
                if self.retry_available
                    && let Some(item) = self.view.current.clone()
                {
                    self.start_selection(
                        vec![item],
                        self.desired_play,
                        ms(core.position),
                        false,
                        false,
                    )
                    .await;
                } else {
                    self.copy_transport(core);
                    self.finish_track().await;
                    self.desired_play = false;
                }
                self.publish();
                return Ok(());
            }
            if let Some(position) = self.initial_seek
                && matches!(core.state, PlaybackState::Ready | PlaybackState::Paused)
            {
                self.initial_seek = None;
                if core.seekable {
                    self.seek(position).await?;
                }
                if self.desired_play {
                    self.engine.execute(AudioCommand::Play).await?;
                }
                return Ok(());
            }
            let previous = self.view.transport.clone();
            let ended = core.state == PlaybackState::Ended;
            self.copy_transport(core);
            if ended {
                self.view.transport.ended_session_id = self.session;
                self.publish();
                self.advance(false, true).await?;
                self.publish();
            } else if self.view.transport != previous {
                if self.view.transport.position_ms != previous.position_ms {
                    self.dirty = true;
                }
                self.publish();
            }
            self.playing_jobs();
        }

        if self.view.mode != Mode::Normal
            && (self.waiting_for_recommendations
                || self.view.queue.position().is_some_and(|index| {
                    self.view.queue.order().len().saturating_sub(index + 1) <= 2
                }))
        {
            self.request_recommendations();
        }
        Ok(())
    }

    fn copy_transport(&mut self, core: PlaybackSnapshot) {
        let status = Status::from(core.state);
        let seek = self.seek_in_progress && status != Status::Seeking && status != Status::Loading;
        if seek {
            self.seek_in_progress = false;
        }
        self.view.transport = Transport {
            status,
            session_id: core.session_id,
            position_ms: ms(core.position),
            duration_ms: core.duration.map(ms),
            buffered_ms: ms(core.buffered),
            played_ms: ms(core.played),
            seekable: core.seekable,
            cached: self.active.as_ref().is_some_and(|active| active.cached),
            error: core.last_error,
            seek_version: self.view.transport.seek_version + u64::from(seek),
            ended_session_id: self.view.transport.ended_session_id,
        };
    }

    fn playing_jobs(&mut self) {
        if self.view.transport.status != Status::Playing {
            return;
        }
        let Some(active) = &mut self.active else {
            return;
        };
        let Some(track) = &self.view.current else {
            return;
        };
        if self
            .report_at
            .is_none_or(|start| start.elapsed() >= Duration::from_secs(5))
        {
            self.report_at = Some(Instant::now());
            let provider = self.provider.clone();
            let account = self.account.clone();
            let id = track.track_id;
            let position = self.view.transport.position_ms;
            let session = active.ncm_session.clone();
            tokio::spawn(async move {
                if let Err(error) = provider
                    .submit_position(&account, id, position, session)
                    .await
                {
                    tracing::debug!(%error, "could not submit playback position");
                }
            });
        }
        if self.view.transport.played_ms >= 10000
            && let Some(url) = active.url_to_cache.take()
        {
            let provider = self.provider.clone();
            let user = self.account.user_id;
            let track = track.clone();
            let quality = active.quality;
            let preference = active.preference;
            let meta = active.meta.clone();
            tokio::spawn(async move {
                provider
                    .cache_audio(track, quality, preference, user, url, meta)
                    .await
            });
        }
    }

    async fn set_mode(&mut self, mode: Mode, playlist_id: Option<u64>) -> Result<()> {
        if self.view.mode == mode {
            return Ok(());
        }
        if mode != Mode::Normal {
            ensure!(self.account.cookie.is_some(), "请先登录网易云");
            ensure!(
                mode != Mode::Intelligence || playlist_id.is_some() && self.view.current.is_some(),
                "心动模式需要当前歌曲和喜欢的歌单"
            );
        }
        self.cancel_recommendations();
        if mode == Mode::Normal {
            self.view.mode = mode;
            if let Some((normal, position)) = self.normal_queue.take() {
                self.view.queue = normal;
                if let Some(item) = self
                    .view
                    .queue
                    .current_id()
                    .and_then(|id| self.view.queue.entry(id))
                    .cloned()
                {
                    self.start_selection(vec![item], true, position, true, true)
                        .await;
                } else {
                    self.select(None, false).await?;
                }
            }
        } else {
            if self.normal_queue.is_none() {
                self.normal_queue =
                    Some((self.view.queue.clone(), self.view.transport.position_ms));
            }
            self.mode_before_recommendations = Some(self.view.mode);
            self.view.mode = mode;
            self.recommendation_playlist = playlist_id;
            self.waiting_for_recommendations = true;
            self.request_recommendations();
        }
        Ok(())
    }

    fn request_recommendations(&mut self) {
        if self.recommendation.is_some()
            || self.view.mode == Mode::Normal
            || self
                .recommendation_time
                .is_some_and(|time| time.elapsed() < Duration::from_secs(2))
        {
            return;
        }
        self.recommendation_time = Some(Instant::now());
        let provider = self.provider.clone();
        let account = self.account.clone();
        let mode = self.view.mode;
        let track = self.view.current.as_ref().map(|entry| entry.track_id);
        let playlist = self.recommendation_playlist;
        self.recommendation = Some(tokio::spawn(async move {
            provider
                .recommendations(&account, mode, track, playlist)
                .await
        }));
    }

    async fn append_recommendations(&mut self, result: Result<Vec<QueueItem>>) -> Result<()> {
        let mut items = result?;
        ensure!(!items.is_empty(), "暂时没有更多推荐歌曲");
        let first = items[0].track_id;
        let entering = self.mode_before_recommendations.take().is_some();
        let waiting = std::mem::take(&mut self.waiting_for_recommendations);
        if entering {
            let current = self.view.current.clone();
            let queue = Arc::make_mut(&mut self.view.queue);
            queue.set_repeat(RepeatMode::Off);
            queue.set_shuffle(false);
            if self.view.mode == Mode::Intelligence
                && let Some(mut item) = current
            {
                item.origin.kind = playlist::OriginKind::Intelligence;
                item.origin.source_id = None;
                let id = item.track_id;
                items.insert(0, item.clone());
                queue.replace(items, Some(id), None);
                self.view.current = Some(item);
                self.play().await?;
            } else {
                queue.replace(items, Some(first), None);
                self.select(Some(first), true).await?;
            }
        } else {
            items.retain(|entry| self.view.queue.entry(entry.track_id).is_none());
            if !items.is_empty() {
                let first = items[0].track_id;
                Arc::make_mut(&mut self.view.queue).add_list(items);
                if waiting {
                    self.select(Some(first), true).await?;
                }
            } else if waiting {
                self.waiting_for_recommendations = true;
            }
        }
        self.dirty = true;
        Ok(())
    }

    fn request_cover(&mut self) {
        if let Some(task) = self.cover.take() {
            task.abort();
        }
        self.view.colors = None;
        let url = self
            .view
            .current
            .as_ref()
            .and_then(|item| item.summary.as_ref())
            .and_then(|summary| summary.cover_url.clone());
        if let Some(url) = url {
            let covers = self.covers.clone();
            self.cover = Some(tokio::spawn(async move { covers.get(&url, None).await }));
        }
    }

    fn cancel_selection(&mut self) {
        if let Some(task) = self.resolution.take() {
            task.abort();
        }
        if let Some(task) = self.cover.take() {
            task.abort();
        }
        self.initial_seek = None;
        self.seek_in_progress = false;
    }

    fn cancel_background(&mut self) {
        self.cancel_selection();
        self.cancel_recommendations();
    }

    fn cancel_recommendations(&mut self) {
        if let Some(task) = self.recommendation.take() {
            task.abort();
        }
        self.waiting_for_recommendations = false;
        self.recommendation_time = None;
        self.mode_before_recommendations = None;
    }

    fn mode_owns(&self, item: &QueueItem) -> bool {
        match self.view.mode {
            Mode::Fm => item.origin.kind == playlist::OriginKind::Fm,
            Mode::Intelligence => item.origin.kind == playlist::OriginKind::Intelligence,
            Mode::Normal => true,
        }
    }

    fn leave_recommendations(&mut self) {
        self.cancel_recommendations();
        self.view.mode = Mode::Normal;
        if let Some((normal, _)) = self.normal_queue.take() {
            let queue = Arc::make_mut(&mut self.view.queue);
            queue.set_repeat(normal.repeat());
            queue.set_shuffle(normal.shuffle());
        }
    }

    fn fail(&mut self, error: anyhow::Error) {
        self.view.transport.status = Status::Error;
        self.view.transport.error = Some(error.to_string());
        self.desired_play = false;
    }

    fn reset_transport(&mut self, status: Status, position_ms: u64) {
        self.view.transport = Transport {
            status,
            position_ms,
            seek_version: self.view.transport.seek_version,
            ended_session_id: self.view.transport.ended_session_id,
            duration_ms: self
                .view
                .current
                .as_ref()
                .and_then(|entry| entry.summary.as_ref())
                .map(|summary| summary.duration_ms),
            ..Transport::default()
        };
    }

    fn publish(&self) {
        self.view_tx.send_replace(Arc::new(self.view.clone()));
    }

    async fn persist(&mut self) {
        let (queue, position) = match &self.normal_queue {
            Some((queue, position)) => (queue.as_ref(), *position),
            None => (self.view.queue.as_ref(), self.view.transport.position_ms),
        };
        let profile = SavedProfile {
            queue: queue.clone(),
            history: self.view.history.as_ref().clone(),
            current: self
                .view
                .current
                .as_ref()
                .filter(|item| {
                    self.normal_queue.is_none() && Some(item.track_id) == queue.current_id()
                })
                .cloned(),
            position_ms: position,
            volume: self.view.volume,
            muted: self.view.muted,
            device_id: self.view.device_id.clone(),
            preference: self.view.preference,
            imported: self.imported,
            ..SavedProfile::default()
        };
        self.saved_at = Instant::now();
        match profile.store(&self.dir, self.account.user_id).await {
            Ok(()) => self.dirty = false,
            Err(error) => tracing::warn!(%error, "could not save player state"),
        }
    }
}

async fn completion<T>(task: &mut Option<JoinHandle<Result<T>>>) -> Result<T> {
    match task {
        Some(task) => task.await?,
        None => pending().await,
    }
}

fn ms(time: Duration) -> u64 {
    time.as_millis() as u64
}

fn ncm_session() -> String {
    let alphabet = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
    let mut rng = rand::rng();
    (0..12)
        .map(|_| alphabet[rng.random_range(0..alphabet.len())] as char)
        .collect()
}
