//! 在已设置 AIRA_PLAYER_KEY 的环境里运行 cargo run --example server -- [端口]。
//! 省略端口时使用系统分配的空闲端口，Ctrl+C 后释放 WS 连接和 mpv 实例。
use anyhow::{Context, Result};
use service::{Server, ServerConfig};

#[tokio::main]
async fn main() -> Result<()> {
    let key = std::env::var("AIRA_PLAYER_KEY").context("请设置 AIRA_PLAYER_KEY")?;
    let port = std::env::args()
        .nth(1)
        .map(|s| s.parse())
        .transpose()?
        .unwrap_or(0);
    let server = Server::start(ServerConfig { port, key }).await?;
    println!("音频服务已启动 ws://{}/ws", server.addr);
    tokio::signal::ctrl_c().await?;
    server.shutdown().await
}
