pub mod components;
pub mod ipc;
pub mod libs;
pub mod model;
pub mod state;
pub mod utils;
pub mod views;

use crate::libs::WindowRegistry;

use crate::ipc::model::{IPCTransport, IPCTransportReceiveData};
use crate::ipc::std_io::IPCWithStdIO;
use crate::libs::http_client::ReqwestClient;
use crate::libs::memory_store::MemoryStore;
use crate::libs::persist_store::PersistStore;
use crate::state::GlobalState;
use crate::views::main::{MainRoot, MainView};
use gpui::{App, AppContext, QuitMode};
use gpui_platform::application;
use std::sync::Arc;

/// GPUI 文档所说明的要求：
/// - macOS: Xcode & Metal shader tools.
/// - Windows: MSVC C++ build tools & Windows SDK for the Rust MSVC toolchain.
/// - Linux and FreeBSD: Install the native development packages for your backend and a graphics driver.
fn main() -> anyhow::Result<()> {
    let _ = dotenvy::dotenv();

    tracing::subscriber::set_global_default(
        tracing_subscriber::FmtSubscriber::builder()
            .with_max_level(tracing::Level::INFO)
            .with_writer(std::io::stderr)
            .with_ansi(false)
            .finish(),
    )?;

    let app = application();
    #[cfg(any(target_os = "linux", target_os = "freebsd"))]
    let app = app.with_windowing(libs::panel::windowing());
    // 在 run 之前指定 macOS 的 Accessory 策略
    // 若等到启动回调才改，系统已经为辅助进程创建过 Dock 图标
    // 仍用正常的图形平台创建 GPUI 面板
    #[cfg(target_os = "macos")]
    let app = app.with_windowing(gpui::WindowingRequest::Headless);
    app.with_http_client(Arc::new(ReqwestClient::new()?))
        .with_quit_mode(QuitMode::Explicit)
        .run(|cx: &mut App| {
            init_state(cx).expect("init state failed");
            let receiver = init_ipc(cx);
            let main = cx.new(|cx| MainView::new(cx, receiver));
            cx.set_global(MainRoot(main));
        });

    Ok(())
}

fn init_state(cx: &mut App) -> anyhow::Result<()> {
    let dir = std::env::var_os("AIRA_UI_NATIVE_DATA_DIR").unwrap_or_else(|| "./temp/store".into());
    cx.set_global(PersistStore::new(dir)?);
    cx.set_global(MemoryStore::default());
    GlobalState::init(cx);
    WindowRegistry::init(cx);
    cx.set_global(IPCWithStdIO::new());
    Ok(())
}

fn init_ipc(cx: &mut App) -> async_channel::Receiver<IPCTransportReceiveData> {
    // 回调只在专用 stdin 线程运行。开窗期间让读管道的一侧等待，限制已反序列化的
    // 歌单和歌词占用；不能用 try_send 丢弃切歌、开关窗口或跳转等有顺序的消息。
    let (sender, receiver) = async_channel::bounded::<IPCTransportReceiveData>(64);
    let _ = IPCWithStdIO::from_global(cx).receive(Box::new(move |data| {
        let _ = sender.send_blocking(data);
    }));
    receiver
}
