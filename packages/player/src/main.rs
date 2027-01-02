//! Electron 只负责进程生命周期。播放操作与采样均通过 service 提供的 /ws 完成。
use anyhow::{Context, Result, bail};
use serde_json::json;
use service::{Server, ServerConfig, player::AudioOutput};
use std::{
    env,
    io::{self, Write},
};
use tokio::sync::oneshot;

fn config() -> Result<ServerConfig> {
    let key = env::var("AIRA_PLAYER_KEY").context("缺少 AIRA_PLAYER_KEY")?;
    let args: Vec<_> = env::args().skip(1).collect();
    let port = match args.as_slice() {
        [] => 0,
        [option, value] if option == "--port" => value.parse().context("无效的端口")?,
        _ => bail!("用法：player [--port <端口>]"),
    };
    Ok(ServerConfig { port, key })
}

fn main() -> Result<()> {
    // 在创建 Tokio 线程前发出第一条记录。宿主从 spawn 开始计时，两个时间点
    // 之间包含系统加载及校验动态库的开销。stdout 只留给 ready 协议。
    tracing::subscriber::set_global_default(
        tracing_subscriber::fmt()
            .json()
            .without_time()
            .with_ansi(false)
            .with_writer(io::stderr)
            .with_max_level(tracing::Level::INFO)
            .finish(),
    )?;
    tracing::info!(target: "player::startup", "已进入 Rust，创建 Tokio 运行时");
    run()
}

// 播放状态串行更新，但各 WS 连接独立处理采样和 FFT
// 多线程运行时按可用并行度分配 worker
// 压测可用 TOKIO_WORKER_THREADS 覆盖
#[tokio::main]
async fn run() -> Result<()> {
    tracing::info!(target: "player::startup", "Tokio 已就绪，解析启动配置");
    let server = Server::start_with_access(
        config()?,
        AudioOutput::System,
        env::var("AIRA_PLAYER_OBSERVER_KEY").ok(),
    )
    .await?;
    tracing::info!(target: "player::startup", port = server.addr.port(), "写入 ready 握手");
    // stdout 仅传递一行就绪消息。端口 0 必须回传实际监听端口，访问密钥不写入输出。
    let ready = json!({"type": "ready", "protocolVersion": 1, "port": server.addr.port()});
    let mut stdout = io::stdout();
    writeln!(stdout, "{ready}")?;
    stdout.flush()?;

    // stdin 由主进程独占。主动关闭管道和宿主崩溃都会产生 EOF，统一走优雅退出。
    // 独立线程允许 Ctrl+C 时直接退出，避免 Tokio 等待不可取消的阻塞读取。
    let (closed, eof) = oneshot::channel();
    std::thread::spawn(move || {
        let _ = io::copy(&mut io::stdin().lock(), &mut io::sink());
        let _ = closed.send(());
    });
    tokio::select! {
        _ = eof => {},
        _ = tokio::signal::ctrl_c() => {},
    }
    server.shutdown().await
}
