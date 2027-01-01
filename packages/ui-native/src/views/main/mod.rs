use crate::ipc::model::{
    IPCTransport, IPCTransportNotifyData, IPCTransportReceiveData as Message,
    ReceiveGlobalData as Data,
};
use crate::ipc::std_io::IPCWithStdIO;
use crate::libs::{
    WindowCreator, WindowRegistry, WindowRole,
    memory_store::MemoryStore,
    persist_store::PersistStore,
    store::{Store, StoreItem},
};
use crate::model::player::{Osd, OsdIcon};
use crate::state::GlobalState;
use crate::views::osd::OsdView;
use gpui::{App, AsyncApp, Context, Entity, Global};
use serde::{Deserialize, Serialize};

#[derive(Default, Debug, Clone, Serialize, Deserialize)]
struct Guides {
    spotlight: bool,
    notify: bool,
}
impl StoreItem for Guides {
    fn key() -> &'static str {
        "native_guides"
    }
}
impl Guides {
    fn load(cx: &mut App) -> Self {
        if GlobalState::is_dev(cx) {
            MemoryStore::from_global(cx).get::<Self>()
        } else {
            PersistStore::from_global(cx).get::<Self>()
        }
        .unwrap_or_default()
    }

    fn save(&self, cx: &mut AsyncApp) {
        cx.update(|cx| {
            // 只隔离开发环境的引导记录，通知位置等其他偏好仍按原规则保存。
            if GlobalState::is_dev(cx) {
                MemoryStore::from_global(cx).set(self.clone());
                return;
            }
            let store = PersistStore::from_global(cx);
            store.set(self.clone());
            if let Err(e) = store.sync() {
                tracing::warn!("save native guides: {e}");
            }
        });
    }

    fn auto_open(&self, allowed: bool, has_queue: bool) -> bool {
        allowed && has_queue && !self.spotlight
    }
}

fn spotlight_tip(shortcut: &str) -> String {
    match shortcut {
        "" => "在设置中绑定 Spotlight 快捷键，快速查看播放列表".into(),
        key => format!("按 {key} 打开 Spotlight\n搜索播放列表，按回车播放"),
    }
}

pub struct MainView;
impl MainView {
    pub fn new(cx: &mut Context<Self>, ipc: async_channel::Receiver<Message>) -> Self {
        let mut guides = Guides::default();
        cx.spawn(async move |_, cx| {
            #[cfg(target_os = "linux")]
            if let Err(error) = Self::probe_renderer(cx).await {
                tracing::error!("GPUI renderer probe failed: {error:#}");
                cx.update(|cx| cx.quit());
                return;
            }
            // 开窗完成后才处理下一条消息。避免两条引导同时到达时创建两个 OSD 窗口。
            while let Ok(message) = ipc.recv().await {
                if let Err(e) = Self::handle(message, &mut guides, cx).await {
                    tracing::error!("native window: {e:#}");
                }
            }
            cx.update(|cx| cx.quit());
        })
        .detach();
        MainView
    }

    /// 用与面板相同的透明表面初始化渲染器，不注册业务窗口，不读取或保存窗口位置。
    #[cfg(target_os = "linux")]
    async fn probe_renderer(cx: &mut AsyncApp) -> anyhow::Result<()> {
        use gpui::{AppContext, Bounds, EmptyView, WindowBounds, WindowOptions, point, px, size};

        // X11 即使 show=false 也会映射窗口，放到屏幕外且禁止获取焦点。
        let bounds = Bounds::new(point(px(-32.), px(-32.)), size(px(1.), px(1.)));
        let options = WindowOptions {
            window_bounds: Some(WindowBounds::Windowed(bounds)),
            show: false,
            focus: false,
            ..WindowCreator::panel()
        };
        let probe = cx
            .open_window(options, |_, cx| cx.new(|_| EmptyView))
            .await?;
        // X11 / XWayland 等首帧回调结束再移除。原生 Wayland 不允许指定屏幕外位置，
        // 在映射前仅验证 GPUI 创建窗口、渲染器和绘制首帧，避免抢占焦点。
        let (done, frame) = futures::channel::oneshot::channel();
        probe.update(cx, |_, win, _| {
            if crate::libs::panel::window_id(win).is_some() {
                win.on_next_frame(move |_, _| {
                    let _ = done.send(());
                });
            }
        })?;
        let _ = frame.await;
        probe.update(cx, |_, win, _| win.remove_window())?;
        cx.update(|cx| IPCWithStdIO::from_global(cx).notify(IPCTransportNotifyData::RendererReady))
    }

    async fn handle(
        message: Message,
        guides: &mut Guides,
        cx: &mut AsyncApp,
    ) -> anyhow::Result<()> {
        let opened_spotlight = match message {
            Message::Global(mode @ Data::AppMode { .. }) => {
                *guides = cx.update(|cx| {
                    GlobalState::apply(cx, mode);
                    Guides::load(cx)
                });
                return Ok(());
            }
            Message::Global(data) => {
                let check_queue = matches!(
                    data,
                    Data::Queue(_) | Data::Spotlight { .. } | Data::AutoPopups(true)
                );
                let notify = cx.update(|cx| {
                    // 正常切歌只看曲目变化。登录时可单独展示一次尚未见过的通知。
                    let present = match &data {
                        Data::Track(track) => GlobalState::is_track_change(cx, track.id),
                        Data::AutoPopups(true) => {
                            !guides.notify && GlobalState::track(cx).is_some()
                        }
                        _ => false,
                    };
                    if matches!(data, Data::Spotlight { enabled: false, .. }) {
                        Self::close(WindowRole::Spotlight, cx);
                    }
                    if matches!(data, Data::Clear | Data::Notifications(false)) {
                        Self::close(WindowRole::Notify, cx);
                    }
                    GlobalState::apply(cx, data);
                    if present
                        && GlobalState::notifications(cx)
                        && !cx.global::<WindowRegistry>().has(WindowRole::Notify)
                    {
                        return Some(WindowCreator::notify(cx));
                    }
                    None
                });
                if let Some(open) = notify {
                    open.await?;
                    if !guides.notify {
                        guides.notify = true;
                        guides.save(cx);
                        if cx.update(|cx| GlobalState::auto_popups(cx)) {
                            Self::tip(
                                "拖动切歌通知可调整位置\n悬停后点展开，查看最近播放和下一首".into(),
                                cx,
                            )
                            .await?;
                        }
                    }
                }
                // 只有自动展开要求登录且队列非空。按钮和快捷键也走下方同一份首次引导。
                if !check_queue
                    || !cx.update(|cx| {
                        guides.auto_open(
                            GlobalState::auto_popups(cx),
                            !GlobalState::tracks(cx).is_empty(),
                        )
                    })
                {
                    return Ok(());
                }
                Self::spotlight(false, cx).await?
            }
            Message::OpenSpotlight(request_id) => {
                // 先回执实际开窗结果，避免引导 OSD 失败或延迟导致按钮误回退。
                let result = Self::spotlight(false, cx).await;
                cx.update(|cx| {
                    IPCWithStdIO::from_global(cx).notify(IPCTransportNotifyData::SpotlightOpened {
                        request_id,
                        opened: matches!(result, Ok(true)),
                    })
                })?;
                result?
            }
            Message::OpenPanel {
                panel,
                session,
                anchor,
            } => {
                let result = cx
                    .update(|cx| WindowCreator::auxiliary(cx, panel, session, anchor))
                    .await;
                use crate::model::panel::PanelAction;
                let action = if result.is_ok() {
                    PanelAction::Opened
                } else {
                    PanelAction::Failed
                };
                cx.update(|cx| crate::views::panels::notify(panel, session, None, action, cx));
                result?;
                return Ok(());
            }
            Message::ClosePanel { panel, session } => {
                cx.update(|cx| crate::views::panels::receive(panel, session, None, None, cx));
                return Ok(());
            }
            Message::Panel {
                panel,
                session,
                track_id,
                data,
            } => {
                cx.update(|cx| {
                    crate::views::panels::receive(panel, session, track_id, Some(data), cx)
                });
                return Ok(());
            }
            Message::OpenRadio(session) => {
                let result = cx.update(|cx| WindowCreator::radio(cx, session)).await;
                let action = if result.is_ok() {
                    crate::model::radio::RadioAction::Opened
                } else {
                    crate::model::radio::RadioAction::Failed
                };
                cx.update(|cx| crate::views::radio::notify(session, None, action, cx));
                result?;
                return Ok(());
            }
            Message::CloseRadio(session) => {
                cx.update(|cx| crate::views::radio::receive(session, None, None, cx));
                return Ok(());
            }
            Message::Radio {
                session,
                track_id,
                data,
            } => {
                cx.update(|cx| crate::views::radio::receive(session, track_id, Some(data), cx));
                return Ok(());
            }
            Message::ToggleSpotlight => Self::spotlight(true, cx).await?,
            Message::Osd(data) => return Self::osd(data, cx).await,
        };

        if opened_spotlight && !guides.spotlight {
            guides.spotlight = true;
            guides.save(cx);
            if let Some(text) = cx.update(|cx| {
                if GlobalState::auto_popups(cx) {
                    GlobalState::spotlight_shortcut(cx).map(spotlight_tip)
                } else {
                    None
                }
            }) {
                Self::tip(text, cx).await?;
            }
        }
        Ok(())
    }

    fn close(role: WindowRole, cx: &mut App) {
        if let Some(handle) = WindowRegistry::get_handle_by_role(cx, role) {
            let _ = handle.update(cx, |_, win, _| win.remove_window());
        }
    }

    async fn spotlight(toggle: bool, cx: &mut AsyncApp) -> anyhow::Result<bool> {
        let (opened, opening) = cx.update(|cx| {
            if GlobalState::spotlight_shortcut(cx).is_none() {
                return (false, None);
            }
            if let Some(handle) = WindowRegistry::get_handle_by_role(cx, WindowRole::Spotlight)
                && handle
                    .update(cx, |_, w, cx| {
                        if toggle {
                            w.remove_window();
                        } else {
                            crate::libs::panel::activate_panel(w, cx);
                        }
                    })
                    .is_ok()
            {
                return (!toggle, None);
            }
            (true, Some(WindowCreator::spotlight(cx)))
        });
        if let Some(open) = opening {
            open.await?;
        }
        Ok(opened)
    }
    async fn tip(text: String, cx: &mut AsyncApp) -> anyhow::Result<()> {
        Self::osd(
            Osd {
                text,
                icon: OsdIcon::Info,
                duration_ms: 6500,
                level: None,
            },
            cx,
        )
        .await
    }
    async fn osd(data: Osd, cx: &mut AsyncApp) -> anyhow::Result<()> {
        let opening = cx.update(|cx| {
            if let Some(handle) = WindowRegistry::get_handle_by_role(cx, WindowRole::Osd)
                .and_then(|h| h.downcast::<OsdView>())
                && handle
                    .update(cx, |view, w, cx| view.push(data.clone(), w, cx))
                    .is_ok()
            {
                return None;
            }
            Some(WindowCreator::osd(cx, data))
        });
        if let Some(open) = opening {
            open.await?;
        }
        Ok(())
    }
}

pub struct MainRoot(pub Entity<MainView>);
impl Global for MainRoot {}

#[cfg(test)]
mod tests {
    use super::{Guides, spotlight_tip};

    #[test]
    fn manual_spotlight_and_auto_open_share_one_guide() {
        let mut guides = Guides::default();
        assert!(!guides.auto_open(false, true));
        assert!(!guides.auto_open(true, false));
        assert!(guides.auto_open(true, true));
        assert!(spotlight_tip("Ctrl+J").contains("Ctrl+J"));
        guides.spotlight = true;
        assert!(!guides.auto_open(true, true));
        assert!(!guides.notify);
    }
}
