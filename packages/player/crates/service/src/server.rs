use crate::{
    cover::Covers,
    player::{self, Request, View},
    provider::Provider,
    websocket::handler,
};
use anyhow::Result;
use axum::{Router, routing::get};
use player_core::controller::AudioEngine;
use reqwest::Url;
use serde::Deserialize;
use std::{
    collections::HashMap,
    net::{Ipv4Addr, SocketAddr},
    path::PathBuf,
    sync::{Arc, Mutex, atomic::AtomicU64},
};
use tokio::{
    net::TcpListener,
    sync::{mpsc, watch},
    task::JoinHandle,
};
use tokio_util::sync::CancellationToken;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    #[serde(default)]
    pub port: u16,
    pub token: String,
    #[serde(default)]
    pub origins: Vec<String>,
    pub ncm_url: UrlConfig,
    pub store_url: Option<UrlConfig>,
    pub store_token: Option<String>,
    pub data_dir: PathBuf,
}

#[derive(Deserialize)]
#[serde(transparent)]
pub struct UrlConfig(pub String);

pub(crate) struct State {
    pub token: String,
    pub origins: Vec<String>,
    pub view: watch::Receiver<Arc<View>>,
    pub requests: mpsc::Sender<Request>,
    pub engine: AudioEngine,
    pub covers: Arc<Covers>,
    pub shutdown: CancellationToken,
    pub next_connection: AtomicU64,
    pub spectrum_rates: Mutex<HashMap<u64, u32>>,
}

pub struct RunningService {
    pub address: SocketAddr,
    shutdown: CancellationToken,
    server: JoinHandle<std::io::Result<()>>,
    player: JoinHandle<()>,
}

impl RunningService {
    pub fn shutdown_token(&self) -> CancellationToken {
        self.shutdown.clone()
    }

    pub async fn wait(mut self) -> Result<()> {
        // 网络和播放器共享退出令牌。任一任务主动退出后，也关闭另一侧。
        tokio::select! {
            server = &mut self.server => {
                self.shutdown.cancel();
                self.player.await?;
                server??;
                Ok(())
            }
            player = &mut self.player => {
                self.shutdown.cancel();
                self.server.await??;
                player?;
                Ok(())
            }
        }
    }
}

pub async fn start(config: Config) -> Result<RunningService> {
    anyhow::ensure!(!config.token.is_empty(), "缺少音频服务访问凭据");
    let ncm = Url::parse(&config.ncm_url.0)?;
    let store = config.store_url.map(|url| Url::parse(&url.0)).transpose()?;
    let provider = Provider::new(ncm, store, config.store_token)?;
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, config.port)).await?;
    let address = listener.local_addr()?;
    let shutdown = CancellationToken::new();
    let covers = Arc::new(Covers::new(provider.clone())?);
    let player = player::start(provider, covers.clone(), config.data_dir, shutdown.clone()).await?;
    let state = Arc::new(State {
        token: config.token,
        origins: config.origins,
        view: player.view,
        requests: player.requests,
        engine: player.engine,
        covers,
        shutdown: shutdown.clone(),
        next_connection: AtomicU64::new(1),
        spectrum_rates: Mutex::new(HashMap::new()),
    });
    let router = Router::new()
        .route("/ws", get(handler::upgrade))
        .with_state(state);
    let stopping = shutdown.clone();
    let server = tokio::spawn(async move {
        axum::serve(listener, router)
            .with_graceful_shutdown(stopping.cancelled_owned())
            .await
    });
    Ok(RunningService {
        address,
        shutdown,
        server,
        player: player.done,
    })
}
