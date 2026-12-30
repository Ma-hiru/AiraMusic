mod commands;
mod engine;
mod model;
mod playback;
mod samples;

use anyhow::{Context, Result};
pub use model::*;
pub(crate) use samples::Samples;
use tokio::sync::{broadcast, mpsc, oneshot};
use tokio_util::sync::CancellationToken;

pub(crate) type SampleStream = broadcast::Receiver<std::sync::Arc<Samples>>;
enum Input {
    Command(AudioCommand, oneshot::Sender<Result<AudioResult>>),
    Listen(oneshot::Sender<Result<SampleStream>>),
}

/// 所有窗口共用一个实例。mpv 状态只在一个任务里变更，WS 写入速度不会阻塞解码线程。
#[derive(Clone)]
pub struct Player {
    tx: mpsc::Sender<Input>,
    events: broadcast::Sender<AudioChange>,
    stop: CancellationToken,
}
impl Player {
    pub fn new(output: AudioOutput) -> Result<Self> {
        let (tx, rx) = mpsc::channel(64);
        let (events, _) = broadcast::channel(128);
        let stop = CancellationToken::new();
        let engine = engine::Engine::new(output, events.clone())?;
        tokio::runtime::Handle::try_current()?.spawn(engine.run(rx, stop.clone()));
        Ok(Self { tx, events, stop })
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AudioChange> {
        self.events.subscribe()
    }

    async fn request<T>(
        &self,
        wrap: impl FnOnce(oneshot::Sender<Result<T>>) -> Input,
    ) -> Result<T> {
        let (tx, rx) = oneshot::channel();
        self.tx
            .send(wrap(tx))
            .await
            .map_err(|_| anyhow::anyhow!("音频服务已关闭"))?;
        rx.await.context("音频服务已停止")?
    }

    pub async fn execute(&self, cmd: AudioCommand) -> Result<AudioResult> {
        self.request(|tx| Input::Command(cmd, tx)).await
    }

    pub async fn snapshot(&self) -> Result<AudioState> {
        let AudioResult::State(state) = self.execute(AudioCommand::GetState).await? else {
            unreachable!()
        };
        Ok(state)
    }

    pub(crate) async fn samples(&self) -> Result<SampleStream> {
        self.request(Input::Listen).await
    }

    pub async fn shutdown(&self) {
        self.stop.cancel();
        self.tx.closed().await;
    }
}
