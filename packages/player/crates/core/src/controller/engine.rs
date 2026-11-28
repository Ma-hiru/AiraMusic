use super::{
    AudioCommand, AudioEvent, AudioEventKind, AudioInput, PlaybackSnapshot, PlaybackState,
    session::AudioSession,
};
use crate::{
    SpectrumFrame,
    analyzer::SpectrumHub,
    error::ControllerError,
    playback::{self, PlaybackOptions},
};
use anyhow::Result;
use reqwest::Client;
use std::{sync::Arc, thread, time::Duration};
use tokio::{
    runtime::Handle,
    sync::{broadcast, mpsc, oneshot, watch},
    time::{self, MissedTickBehavior},
};

const COMMAND_CAPACITY: usize = 32;
const EVENT_CAPACITY: usize = 64;
const OUTPUT_TICK: Duration = Duration::from_millis(10);
const HTTP_READ_TIMEOUT: Duration = Duration::from_secs(30);

/// 音频引擎的控制入口。克隆句柄可以共享同一个播放器和事件源。
#[derive(Clone)]
pub struct AudioEngine {
    commands: mpsc::Sender<CommandRequest>,
    state: watch::Receiver<PlaybackSnapshot>,
    events: Arc<broadcast::Receiver<AudioEvent>>,
    spectrum: SpectrumHub,
}

struct CommandRequest {
    command: AudioCommand,
    reply: oneshot::Sender<Result<()>>,
}

impl AudioEngine {
    /// 在已启用 I/O 与计时器的 Tokio 运行时中创建引擎。
    /// 最后一个控制句柄释放或运行时退出后，控制线程会结束并释放当前会话。
    pub fn new() -> Result<Self> {
        let runtime = Handle::try_current().map_err(ControllerError::Runtime)?;
        let client = Client::builder()
            .connect_timeout(HTTP_READ_TIMEOUT)
            .read_timeout(HTTP_READ_TIMEOUT)
            .build()
            .map_err(ControllerError::HttpClient)?;
        let options = PlaybackOptions::default();
        let snapshot = PlaybackSnapshot::idle(&options, 0);
        let (commands, command_rx) = mpsc::channel(COMMAND_CAPACITY);
        let (state_tx, state) = watch::channel(snapshot.clone());
        let (event_tx, events) = broadcast::channel(EVENT_CAPACITY);
        let spectrum = SpectrumHub::new();

        let controller = Controller {
            runtime: runtime.clone(),
            client,
            options,
            command_rx,
            state_tx,
            event_tx,
            snapshot,
            next_session_id: 1,
            session: None,
            spectrum: spectrum.clone(),
        };
        let (runtime_alive, shutdown) = oneshot::channel::<()>();
        let (exited, thread_done) = oneshot::channel::<()>();
        let worker_runtime = runtime.clone();
        thread::Builder::new()
            .name("audio-controller".into())
            .spawn(move || {
                // 设备操作可能同步等候平台后端。将它们限制在控制线程；
                // block_on 在这个线程上只驱动控制循环，HTTP I/O 仍由调用方的 Tokio 运行时驱动。
                let _exited = exited;
                worker_runtime.block_on(controller.run(shutdown));
            })
            .map_err(ControllerError::StartThread)?;
        runtime.spawn(async move {
            // 即使外部还持有 AudioEngine，运行时销毁此任务时也会关闭 shutdown，
            // 控制线程随即丢弃会话，唤醒仍在同步读 HTTP 的解码任务。
            let _runtime_alive = runtime_alive;
            let _ = thread_done.await;
        });

        Ok(Self {
            commands,
            state,
            events: Arc::new(events),
            spectrum,
        })
    }

    /// 等待控制线程处理命令。Load 和 Seek 在请求被接受后返回，
    /// 打开、定位、输出启动和播放结果由快照和事件报告。
    pub async fn execute(&self, command: AudioCommand) -> Result<()> {
        let (reply, response) = oneshot::channel();
        self.commands
            .send(CommandRequest { command, reply })
            .await
            .map_err(|_| ControllerError::Closed)?;
        response.await.map_err(|_| ControllerError::Closed)?
    }

    pub fn snapshot(&self) -> PlaybackSnapshot {
        self.state.borrow().clone()
    }

    /// 保留最新快照，适合订阅播放进度。慢订阅者会直接看到最新值。
    pub fn subscribe_state(&self) -> watch::Receiver<PlaybackSnapshot> {
        self.state.clone()
    }

    /// 先订阅事件再读取快照，处理序号大于快照的事件。
    /// 发生 Lagged 时重新读取快照即可恢复。
    pub fn subscribe(&self) -> broadcast::Receiver<AudioEvent> {
        self.events.resubscribe()
    }

    /// 频谱是独立的最新值流，订阅方不会因绘制较慢而积累旧帧。
    pub fn subscribe_spectrum(&self) -> watch::Receiver<Option<Arc<SpectrumFrame>>> {
        self.spectrum.subscribe()
    }

    /// 由上层按当前所有订阅者的最高帧率设置，传 0 停止把 PCM 送到分析线程。
    pub fn set_spectrum_fps(&self, fps: u32) {
        self.spectrum.set_fps(fps);
    }
}

struct Controller {
    runtime: Handle,
    client: Client,
    options: PlaybackOptions,
    command_rx: mpsc::Receiver<CommandRequest>,
    state_tx: watch::Sender<PlaybackSnapshot>,
    event_tx: broadcast::Sender<AudioEvent>,
    snapshot: PlaybackSnapshot,
    next_session_id: u64,
    session: Option<AudioSession>,
    spectrum: SpectrumHub,
}

impl Controller {
    async fn run(mut self, mut shutdown: oneshot::Receiver<()>) {
        let mut tick = time::interval(OUTPUT_TICK);
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        loop {
            if self.command_rx.is_closed() {
                break;
            }
            let needs_tick = self
                .session
                .as_ref()
                .is_some_and(AudioSession::needs_output_tick);
            let mut response = None;
            let mut error = None;
            tokio::select! {
                biased;
                _ = &mut shutdown => break,
                request = self.command_rx.recv() => {
                    let Some(request) = request else { break };
                    response = Some((request.reply, self.apply(request.command)));
                }
                update = AudioSession::next_decoder_update(&mut self.session) => {
                    error = update
                        .and_then(|update| self.session_mut()?.accept_decoder_update(update))
                        .err();
                }
                _ = tick.tick(), if needs_tick => {}
            }

            if let Some(session) = &mut self.session {
                if error.is_none() {
                    error = session
                        .advance(&self.options, &self.runtime, &self.spectrum)
                        .err();
                }
                session.update_snapshot(&mut self.snapshot);
            }
            let error = error.map(|error| {
                self.session = None;
                self.snapshot.state = PlaybackState::Error;
                self.snapshot.seekable = false;
                self.snapshot.output_format = None;
                self.snapshot.buffered = Duration::ZERO;
                self.snapshot.last_error = Some(error.to_string());
                Arc::new(error)
            });
            self.publish(error);
            if let Some((reply, result)) = response {
                let _ = reply.send(result);
            }
        }
    }

    fn apply(&mut self, command: AudioCommand) -> Result<()> {
        match command {
            AudioCommand::Load { input } => self.load(Arc::new(input)),
            AudioCommand::Play | AudioCommand::Resume => {
                if self.snapshot.state == PlaybackState::Ended {
                    let input = self.session_mut()?.input.clone();
                    self.load(input);
                }
                self.session_mut()?.play()?;
            }
            AudioCommand::Pause => {
                if self.snapshot.state != PlaybackState::Ended {
                    self.session_mut()?.pause()?;
                }
            }
            AudioCommand::Stop => {
                self.session = None;
                self.snapshot = PlaybackSnapshot::idle(&self.options, self.snapshot.sequence);
            }
            AudioCommand::Seek { position } => self.session_mut()?.seek(position)?,
            AudioCommand::SetVolume { volume } => {
                let volume = playback::normalize_volume(volume)?;
                if let Some(playback) = self.session.as_ref().and_then(|s| s.playback.as_ref()) {
                    playback.set_volume(volume)?;
                }
                self.options.volume = volume;
                self.snapshot.volume = volume;
            }
            AudioCommand::SetOutputDevice { device_id } => {
                if let Some(playback) = self.session.as_mut().and_then(|s| s.playback.as_mut()) {
                    playback.set_output_device(device_id.as_deref())?;
                } else if let Some(id) = device_id.as_deref() {
                    playback::resolve_device(Some(id))?;
                }
                self.options.device_id = device_id.clone();
                self.snapshot.device_id = device_id;
            }
        }
        Ok(())
    }

    fn session_mut(&mut self) -> Result<&mut AudioSession> {
        self.session
            .as_mut()
            .ok_or_else(|| ControllerError::NoSession.into())
    }

    fn load(&mut self, input: Arc<AudioInput>) {
        // 先丢弃旧会话再建立新的输出路径。旧解码任务即使在取消后才返回，
        // 它的 JoinHandle 已被释放，控制循环只接收现有会话的结果。
        self.session = None;
        self.snapshot = PlaybackSnapshot::idle(&self.options, self.snapshot.sequence);
        self.session = Some(AudioSession::open(
            self.next_session_id,
            input,
            self.client.clone(),
            &self.runtime,
        ));
        self.next_session_id += 1;
    }

    fn publish(&mut self, error: Option<Arc<anyhow::Error>>) {
        let current = self.state_tx.borrow();
        let state_changed =
            current.state != self.snapshot.state || current.session_id != self.snapshot.session_id;
        let device_changed = current.device_id != self.snapshot.device_id;
        drop(current);

        let kinds = [
            state_changed.then_some(AudioEventKind::StateChanged(self.snapshot.state)),
            device_changed.then(|| AudioEventKind::OutputDeviceChanged {
                device_id: self.snapshot.device_id.clone(),
            }),
            error.map(AudioEventKind::Error),
        ];
        let first_sequence = self.snapshot.sequence;
        self.snapshot.sequence += kinds.iter().flatten().count() as u64;
        // 先更新快照，再广播对应状态。接收者拿到事件后可以立即查询同版本或更新的状态。
        self.state_tx.send_if_modified(|current| {
            if *current == self.snapshot {
                return false;
            }
            *current = self.snapshot.clone();
            true
        });
        for (index, kind) in kinds.into_iter().flatten().enumerate() {
            let _ = self.event_tx.send(AudioEvent {
                sequence: first_sequence + index as u64 + 1,
                session_id: self.snapshot.session_id,
                kind,
            });
        }
    }
}
