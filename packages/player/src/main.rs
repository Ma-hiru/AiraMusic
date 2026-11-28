use anyhow::{Context, Result};
use std::{io, thread};

#[tokio::main]
async fn main() -> Result<()> {
    tracing_subscriber::fmt().with_writer(io::stderr).init();
    let config = std::env::var("AIRA_PLAYER_CONFIG").context("缺少播放器启动配置")?;
    let server = service::start(serde_json::from_str(&config)?).await?;
    let shutdown = server.shutdown_token();
    let parent_closed = shutdown.clone();
    thread::Builder::new()
        .name("audio-parent".into())
        .spawn(move || {
            // App 可能直接退出。stdin 的写端随父进程关闭，服务仍有机会清理设备和保存进度。
            let _ = io::copy(&mut io::stdin().lock(), &mut io::sink());
            parent_closed.cancel();
        })?;
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            shutdown.cancel();
        }
    });
    println!(
        "{}",
        serde_json::json!({ "type": "ready", "protocolVersion": 1, "port": server.address.port() })
    );
    server.wait().await
}
