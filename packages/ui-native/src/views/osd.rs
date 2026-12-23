use crate::{
    components::player::{HEART, icon, meter},
    libs::panel::PanelSurface,
    model::player::{Osd, OsdIcon},
    state::GlobalState,
};
use gpui::{prelude::*, *};
use std::time::Duration;

struct Entry {
    id: u64,
    data: Osd,
    _timeout: Task<()>,
}

pub struct OsdView {
    surface: PanelSurface,
    items: Vec<Entry>,
    sequence: u64,
}

fn same_channel(a: &Osd, b: &Osd) -> bool {
    use OsdIcon::*;
    match (&a.icon, &b.icon) {
        (Volume | Muted, Volume | Muted)
        | (Heart | Unheart, Heart | Unheart)
        | (Repeat | Shuffle, Repeat | Shuffle) => true,
        (Info, Info) => a.text == b.text,
        _ => false,
    }
}
impl OsdView {
    pub fn new(data: Osd, window: &mut Window, cx: &mut Context<Self>) -> Self {
        #[cfg(target_os = "macos")]
        {
            use raw_window_handle::{HasWindowHandle, RawWindowHandle};
            if let Ok(handle) = HasWindowHandle::window_handle(window)
                && let RawWindowHandle::AppKit(handle) = handle.as_raw()
            {
                // SAFETY: 只在 GPUI 主线程借用本窗口 NSView。非交互提示既不抢焦点，
                // 也不应因用户正在操作其他应用而被 AppKit 自动隐藏。
                let view = unsafe { handle.ns_view.cast::<objc2_app_kit::NSView>().as_ref() };
                if let Some(panel) = view.window() {
                    panel.setHidesOnDeactivate(false);
                    panel.setIgnoresMouseEvents(true);
                }
            }
        }
        GlobalState::observe_theme(cx, |_, cx| cx.notify()).detach();
        let mut view = Self {
            surface: PanelSurface::new(window),
            items: Vec::new(),
            sequence: 0,
        };
        view.push(data, window, cx);
        view
    }

    pub fn push(&mut self, data: Osd, window: &mut Window, cx: &mut Context<Self>) {
        // 不同提示独立过期。连续调音量只刷新自己的卡片，替换时丢弃旧 Task，
        // 同时用序号防止已唤醒的旧回调误删新消息。
        self.sequence += 1;
        let id = self.sequence;
        let delay = Duration::from_millis(data.duration_ms.clamp(500, 8000).into());
        let timer = cx.spawn_in(window, async move |this, cx| {
            cx.background_executor().timer(delay).await;
            let _ = cx.update(|win, cx| {
                let _ = this.update(cx, |view, cx| {
                    view.items.retain(|item| item.id != id);
                    view.layout(win, cx);
                });
            });
        });
        let entry = Entry {
            id,
            data,
            _timeout: timer,
        };
        if let Some(previous) = self
            .items
            .iter_mut()
            .find(|item| same_channel(&item.data, &entry.data))
        {
            *previous = entry;
        } else {
            if self.items.len() == 5 {
                self.items.remove(0);
            }
            self.items.push(entry);
        }
        self.layout(window, cx);
    }

    fn layout(&self, win: &mut Window, cx: &mut Context<Self>) {
        if self.items.is_empty() {
            win.remove_window();
            return;
        }
        let mut target = win.bounds().size;
        target.height = px(self.items.len() as f32 * 66.);
        if win.bounds().size != target {
            win.resize(target);
        }
        cx.notify();
    }
}
impl Render for OsdView {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        // 整组提示只画一层背景。卡片之间保留分隔线，首尾不会覆盖窗口圆角。
        let colors = GlobalState::colors(cx);
        self.surface
            .root(colors.popover)
            .flex()
            .flex_col()
            .children(self.items.iter().enumerate().map(|(index, item)| {
                Self::card(&item.data, cx).when(index > 0, |card| {
                    card.border_t_1().border_color(colors.outline.opacity(0.16))
                })
            }))
    }
}
impl OsdView {
    fn card(data: &Osd, cx: &App) -> Div {
        let colors = GlobalState::colors(cx);
        let (title, detail) = data.text.split_once('\n').unwrap_or((&data.text, ""));
        let path = match data.icon {
            OsdIcon::Heart | OsdIcon::Unheart => HEART,
            OsdIcon::Volume => "M3 9h4l5-5v16l-5-5H3ZM16 8q4 4 0 8M19 5q7 7 0 14",
            OsdIcon::Muted => "M3 9h4l5-5v16l-5-5H3ZM16 9l6 6m0-6-6 6",
            OsdIcon::Repeat => {
                "M3 11V9a3 3 0 0 1 3-3h14l-3-3m3 3-3 3M21 13v2a3 3 0 0 1-3 3H4l3 3m-3-3 3-3"
            }
            OsdIcon::Shuffle => {
                "M3 6h3c6 0 6 12 12 12h3l-3-3m3 3-3 3M3 18h3c6 0 6-12 12-12h3l-3-3m3 3-3 3"
            }
            OsdIcon::Info => "M12 11v6M12 7v1M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0",
        };
        div()
            .w_full()
            .h(px(66.))
            .flex_shrink_0()
            .flex()
            .items_center()
            .px(px(21.))
            .gap(px(15.))
            .text_color(colors.text)
            .child(
                icon(path, matches!(data.icon, OsdIcon::Heart))
                    .size(px(23.))
                    .text_color(if matches!(data.icon, OsdIcon::Heart) {
                        colors.heart
                    } else {
                        colors.tertiary
                    }),
            )
            .child(
                div()
                    .flex_1()
                    .min_w_0()
                    .flex()
                    .flex_col()
                    .gap(px(6.))
                    .child(
                        div()
                            .line_height(px(19.))
                            .overflow_hidden()
                            .max_h(px(38.))
                            .text_size(px(14.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .child(title.to_owned()),
                    )
                    .when(!detail.is_empty(), |d| {
                        d.child(
                            div()
                                .text_size(px(12.))
                                .line_height(px(16.))
                                .text_color(colors.muted)
                                .truncate()
                                .child(detail.to_owned()),
                        )
                    })
                    .children(data.level.map(|r| meter(r, colors.accent))),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::{Osd, OsdIcon, same_channel};
    #[test]
    fn independent_guides_and_coalesced_volume() {
        let data = |icon, text: &str| Osd {
            icon,
            text: text.into(),
            duration_ms: 2000,
            level: None,
        };
        let a = data(OsdIcon::Info, "A");
        assert!(!same_channel(&a, &data(OsdIcon::Info, "B")));
        assert!(same_channel(&a, &a));
        assert!(same_channel(
            &data(OsdIcon::Volume, "10%"),
            &data(OsdIcon::Muted, "0%")
        ));
    }
}
