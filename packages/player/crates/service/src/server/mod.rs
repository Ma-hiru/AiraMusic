//! 仅监听回环地址。宿主负责生成访问密钥和确定端口，传入 0 可由系统分配。
use crate::{Player, player::AudioOutput, websocket::upgrade};
use anyhow::{Result, ensure};
use axum::{Router, routing::get};
use std::{net::SocketAddr, sync::Arc};
use tokio::{net::TcpListener, sync::Semaphore, task::JoinHandle};
use tokio_util::sync::CancellationToken;

pub struct ServerConfig {
    pub port: u16,
    pub key: String,
}

#[derive(Clone)]
pub(crate) struct Shared {
    pub player: Player,
    pub key: Arc<str>,
    pub controller: Arc<Semaphore>,
    pub stop: CancellationToken,
}

pub struct Server {
    pub addr: SocketAddr,
    pub player: Player,
    stop: CancellationToken,
    task: Option<JoinHandle<std::io::Result<()>>>,
}

impl Server {
    pub async fn shutdown(mut self) -> Result<()> {
        self.stop.cancel();
        self.player.shutdown().await;
        if let Some(task) = self.task.take() {
            task.await??
        }
        Ok(())
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        self.stop.cancel();
    }
}

pub async fn start(config: ServerConfig) -> Result<Server> {
    start_with_output(config, AudioOutput::System).await
}

pub async fn start_with_output(config: ServerConfig, output: AudioOutput) -> Result<Server> {
    ensure!(!config.key.trim().is_empty(), "需要非空的服务访问密钥");
    let listener = TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, config.port)).await?;
    let addr = listener.local_addr()?;
    let player = Player::new(output)?;
    let stop = CancellationToken::new();
    let shared = Shared {
        player: player.clone(),
        key: config.key.into(),
        controller: Arc::new(Semaphore::new(1)),
        stop: stop.clone(),
    };
    let app = Router::new().route("/ws", get(upgrade)).with_state(shared);
    let cancel = stop.clone();
    let task = tokio::spawn(async move {
        axum::serve(listener, app)
            .with_graceful_shutdown(cancel.cancelled_owned())
            .await
    });
    Ok(Server {
        addr,
        player,
        stop,
        task: Some(task),
    })
}
