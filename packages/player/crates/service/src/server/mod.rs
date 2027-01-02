//! 仅监听回环地址。宿主负责生成访问密钥和确定端口，传入 0 可由系统分配
use crate::{Player, player::AudioOutput, websocket::upgrade};
use anyhow::Result;
use axum::{Router, routing::get};
use std::{net::SocketAddr, sync::Arc};
use tokio_util::sync::CancellationToken;

pub struct ServerConfig {
    pub port: u16,
    pub key: String,
}

#[derive(Clone)]
pub(crate) struct ServerStateShared {
    pub player: Player,
    pub key: Arc<str>,
    pub observer_key: Arc<str>,
    pub controller: Arc<tokio::sync::Semaphore>,
    pub stop: CancellationToken,
}

pub struct Server {
    pub addr: SocketAddr,
    pub player: Player,
    stop: CancellationToken,
    server_handle: Option<tokio::task::JoinHandle<std::io::Result<()>>>,
}
impl Server {
    pub async fn start(config: ServerConfig) -> Result<Server> {
        Self::start_with_output(config, AudioOutput::System).await
    }

    pub async fn start_with_output(config: ServerConfig, output: AudioOutput) -> Result<Server> {
        Self::start_with_access(config, output, None).await
    }

    /// 独立运行的示例仍可共用单个 key。Electron 下按角色分发独立凭证，
    /// 不能只靠客户端传入的 role 判断一条连接是否有播放控制权限。
    pub async fn start_with_access(
        config: ServerConfig,
        output: AudioOutput,
        observer_key: Option<String>,
    ) -> Result<Server> {
        anyhow::ensure!(!config.key.trim().is_empty(), "需要非空的服务访问密钥");
        let key: Arc<str> = config.key.into();
        let observer_key = observer_key.map(Arc::from).unwrap_or_else(|| key.clone());
        anyhow::ensure!(!observer_key.trim().is_empty(), "需要非空的观察端密钥");

        tracing::info!(target: "player::startup", port = config.port, "绑定回环端口");
        let listener =
            tokio::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, config.port)).await?;
        let addr = listener.local_addr()?;
        tracing::info!(target: "player::startup", port = addr.port(), "端口已绑定，创建播放器");
        let player = Player::new(output)?;
        tracing::info!(target: "player::startup", "播放器已就绪，注册 WebSocket 路由");
        let stop = CancellationToken::new();

        let app = Router::new()
            .route("/ws", get(upgrade))
            .with_state(ServerStateShared {
                player: player.clone(),
                key,
                observer_key,
                controller: Arc::new(tokio::sync::Semaphore::new(1)),
                stop: stop.clone(),
            });
        let cancel = stop.clone();
        let task = tokio::spawn(async move {
            axum::serve(listener, app)
                .with_graceful_shutdown(cancel.cancelled_owned())
                .await
        });

        Ok(Self {
            addr,
            player,
            stop,
            server_handle: Some(task),
        })
    }

    pub async fn shutdown(mut self) -> Result<()> {
        self.stop.cancel();
        self.player.shutdown().await;
        if let Some(task) = self.server_handle.take() {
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
