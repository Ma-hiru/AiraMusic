use crate::ipc::model::{IPCTransportReceiveData as Message, ReceiveGlobalData as Data};
use crate::libs::{
    WindowCreator, WindowRegistry, WindowRole,
    persist_store::PersistStore,
    store::{Store, StoreItem},
};
use crate::model::player::{Osd, OsdIcon};
use crate::state::GlobalState;
use crate::views::osd::OsdView;
use gpui::{AsyncApp, Context, Entity, Global};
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
    fn save(&self, cx: &mut AsyncApp) {
        cx.update(|cx| {
            // 引导按本机数据目录各记一次。不要把窗口位置、尺寸、歌词展开状态写入这里。
            let store = PersistStore::from_global(cx);
            store.set(self.clone());
            if let Err(e) = store.sync() {
                tracing::warn!("save native guides: {e}");
            }
        });
    }
    fn spotlight_tip(&self, shortcut: Option<&str>, has_queue: bool) -> Option<String> {
        if self.spotlight || !has_queue {
            return None;
        }
        Some(match shortcut? {
            "" => "在设置中绑定 Spotlight 快捷键，快速查看播放列表".into(),
            key => format!("按 {key} 打开 Spotlight\n搜索播放列表，按回车播放"),
        })
    }
}

pub struct MainView;
impl MainView {
    pub fn new(cx: &mut Context<Self>, ipc: async_channel::Receiver<Message>) -> Self {
        let mut guides = PersistStore::from_global(cx)
            .get::<Guides>()
            .unwrap_or_default();
        cx.spawn(async move |_, cx| {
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

    async fn handle(
        message: Message,
        guides: &mut Guides,
        cx: &mut AsyncApp,
    ) -> anyhow::Result<()> {
        match message {
            Message::Global(data) => {
                let check_queue = matches!(data, Data::Queue(_) | Data::Spotlight { .. });
                let notify = cx.update(|cx| {
                    let changed = matches!(&data,Data::Track(t) if Some(t.id)!=GlobalState::id(cx));
                    let close = matches!(data, Data::Clear | Data::Notifications(false));
                    if matches!(data, Data::Spotlight { enabled: false, .. })
                        && let Some(handle) =
                            WindowRegistry::get_handle_by_role(cx, WindowRole::Spotlight)
                    {
                        let _ = handle.update(cx, |_, win, _| win.remove_window());
                    }
                    GlobalState::apply(cx, data);
                    if close
                        && let Some(handle) =
                            WindowRegistry::get_handle_by_role(cx, WindowRole::Notify)
                    {
                        let _ = handle.update(cx, |_, win, _| win.remove_window());
                    } else if changed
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
                        Self::tip(
                            "拖动切歌通知可调整位置\n悬停后点展开，查看最近播放和下一首".into(),
                            cx,
                        )
                        .await?;
                        guides.notify = true;
                        guides.save(cx);
                    }
                }
                // 快捷键和初始队列的到达顺序不固定。两者就绪才自动打开，
                // 空队列、用户关闭功能或开窗失败均不消耗首次引导。
                if check_queue
                    && let Some(text) = cx.update(|cx| {
                        guides.spotlight_tip(
                            GlobalState::spotlight_shortcut(cx),
                            !GlobalState::tracks(cx).is_empty(),
                        )
                    })
                {
                    Self::spotlight(false, cx).await?;
                    Self::tip(text, cx).await?;
                    guides.spotlight = true;
                    guides.save(cx);
                }
            }
            Message::OpenSpotlight | Message::ToggleSpotlight => {
                if cx.update(|cx| GlobalState::spotlight_shortcut(cx).is_some()) {
                    Self::spotlight(matches!(message, Message::ToggleSpotlight), cx).await?;
                }
            }
            Message::Osd(data) => Self::osd(data, cx).await?,
        }
        Ok(())
    }

    async fn spotlight(toggle: bool, cx: &mut AsyncApp) -> anyhow::Result<()> {
        let opening = cx.update(|cx| {
            if let Some(handle) = WindowRegistry::get_handle_by_role(cx, WindowRole::Spotlight)
                && handle
                    .update(cx, |_, w, cx| {
                        if toggle {
                            w.remove_window();
                        } else {
                            cx.activate(true);
                            w.activate_window();
                        }
                    })
                    .is_ok()
            {
                return None;
            }
            Some(WindowCreator::spotlight(cx))
        });
        if let Some(open) = opening {
            open.await?;
        }
        Ok(())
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
    use super::Guides;
    #[test]
    fn wait_for_queue_and_current_shortcut_once() {
        let mut guides = Guides::default();
        assert_eq!(guides.spotlight_tip(None, true), None);
        assert_eq!(guides.spotlight_tip(Some("Ctrl+J"), false), None);
        assert!(
            guides
                .spotlight_tip(Some("Ctrl+J"), true)
                .unwrap()
                .contains("Ctrl+J")
        );
        guides.spotlight = true;
        assert_eq!(guides.spotlight_tip(Some("Ctrl+J"), true), None);
        assert!(!guides.notify);
    }
}
