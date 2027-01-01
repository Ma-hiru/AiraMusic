use super::{Body, Desktop, GlobalState, Panel, PanelAction, PanelKind, drag, notify};
use crate::components::{
    icon::{Icon, icon},
    player::*,
};
use gpui::{prelude::*, *};

fn control(id: &'static str) -> Stateful<Div> {
    button(id)
        .size(px(23.))
        .text_size(px(12.))
        .font_weight(FontWeight::SEMIBOLD)
}

impl Desktop {
    pub(super) fn palette(&self, session: u32, bottom: bool, cx: &Context<Panel>) -> Div {
        let mut row = div()
            .absolute()
            .occlude()
            .left(px(6.))
            .flex()
            .gap(px(5.))
            .bg(GlobalState::colors(cx).surface)
            .rounded_md()
            .p(px(6.))
            .when(bottom, |d| d.bottom(px(30.)))
            .when(!bottom, |d| d.top(px(30.)));
        let presets = [
            0xffffff, 0xff0000, 0x00ff00, 0x0000ff, 0xffff00, 0xff00ff, 0x00ffff, 0xffa500,
            0x800080, 0x008000, 0,
        ];
        for (i, c) in std::iter::once(None).chain(presets.map(Some)).enumerate() {
            let tint = c.map_or(GlobalState::accent(cx), |v| rgb(v).into());
            row = row.child(
                div()
                    .id(("swatch", i))
                    .size(px(17.))
                    .rounded(px(4.))
                    .bg(tint)
                    .cursor_pointer()
                    .border_1()
                    .border_color(white().opacity(0.32))
                    .text_size(px(11.))
                    .text_color(black())
                    .flex()
                    .items_center()
                    .justify_center()
                    .when(i == 0, |d| d.child("自"))
                    .on_click(cx.listener(move |this, _, _, cx| {
                        if let Body::Lyric(d) = &mut this.body {
                            cx.stop_propagation();
                            d.color = c;
                            d.set_palette(false, cx);
                            notify(PanelKind::Lyric, session, None, PanelAction::Color(c), cx);
                        }
                    })),
            );
        }
        row
    }

    /// 两种状态共用封面、跑马灯及可用宽度，收起时只撤掉两侧控件和拖动区域。
    fn track_info(&self, win: &Window, cx: &Context<Panel>) -> Div {
        let mut center = div().flex().gap(px(8.)).items_center().flex_shrink_0();
        if let Some(t) = GlobalState::track(cx) {
            let title = format!(
                "{} - {}",
                t.title,
                t.artists
                    .iter()
                    .map(|a| a.name.as_str())
                    .collect::<Vec<_>>()
                    .join("/")
            );
            let viewport = win.viewport_size().width.as_f32();
            let width = (viewport * 0.35).min(viewport - 410.).max(1.);
            let album = cover_frame(20.).rounded_full();
            let album = if let Some(url) = crate::libs::covers::cover_uri(t.id, &t.album.pic_url) {
                album.child(
                    img(url)
                        .rounded_full()
                        .size_full()
                        .object_fit(ObjectFit::Cover),
                )
            } else {
                album.child(icon(Icon::Music, false).size(px(12.)))
            };
            center = center
                .child(album)
                .child(self.title.row(&title, width, win, cx));
        }
        center
    }

    pub(super) fn compact_info(&self, win: &Window, cx: &Context<Panel>) -> Div {
        div()
            .w_full()
            .h(px(28.))
            .flex()
            .items_center()
            .justify_center()
            .child(
                self.track_info(win, cx)
                    .text_color(white())
                    .rounded_full()
                    .bg(black().opacity(0.38))
                    .px(px(5.))
                    .py(px(2.)),
            )
    }

    pub(super) fn toolbar(&self, session: u32, win: &Window, cx: &Context<Panel>) -> Div {
        let tint = self
            .color
            .map_or(GlobalState::accent(cx), |v| rgb(v).into());
        let font = |id, title: &'static str, step: i32| {
            control(id)
                .child(title)
                .on_click(cx.listener(move |this, _, _, cx| {
                    if let Body::Lyric(d) = &mut this.body {
                        d.font = d
                            .font
                            .saturating_add_signed(step)
                            .clamp(super::MIN_FONT, super::MAX_FONT);
                        notify(
                            PanelKind::Lyric,
                            session,
                            None,
                            PanelAction::Font(d.font),
                            cx,
                        );
                        cx.notify();
                    }
                }))
        };
        let toggle = |name, title: &'static str, exists: bool, on: bool, action| {
            let id = GlobalState::id(cx);
            let b = control(name).child(title).when(on && exists, |d| {
                d.bg(GlobalState::colors(cx).fill)
                    .text_color(GlobalState::colors(cx).ink)
            });
            if exists {
                b.on_click(move |_, _, cx| notify(PanelKind::Lyric, session, id, action, cx))
            } else {
                b.opacity(0.35).cursor_default()
            }
        };
        let bar = div()
            .relative()
            .w_full()
            .h(px(28.))
            .flex()
            .items_center()
            .px(px(7.))
            .gap(px(5.))
            .rounded_md()
            .bg(GlobalState::colors(cx).popover.opacity(0.9))
            .text_color(white())
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _, _, cx| {
                    if let Body::Lyric(d) = &mut this.body {
                        d.show(cx);
                    }
                }),
            )
            .child(
                drag()
                    .absolute()
                    .left(px(90.))
                    .right(px(196.))
                    .top_0()
                    .bottom_0(),
            );
        // 左右两列始终等宽。封面与文字共同居中，短标题只占用实际排版宽度。
        let side = || div().flex_1().min_w_0().flex().items_center().gap(px(5.));
        let left = side()
            .child(
                control("color")
                    .child(
                        div()
                            .rounded(px(4.))
                            .size(px(16.))
                            .bg(tint)
                            .border_1()
                            .border_color(white().opacity(0.4)),
                    )
                    .on_click(cx.listener(|this, _, _, cx| {
                        if let Body::Lyric(d) = &mut this.body {
                            d.set_palette(!d.palette, cx);
                        }
                    })),
            )
            .child(font("larger", "A+", 2))
            .child(font("smaller", "A−", -2));
        let center = self.track_info(win, cx);
        let p = GlobalState::progress(cx);
        let right = side()
            .justify_end()
            .child(
                div()
                    .text_size(px(12.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .whitespace_nowrap()
                    .child(format!("{} / {}", time(p.seconds), time(p.duration))),
            )
            .child(toggle(
                "roman",
                "音",
                self.versions.has_roman,
                self.versions.roman,
                PanelAction::Roman,
            ))
            .child(toggle(
                "translate",
                "译",
                self.versions.has_translation,
                self.versions.translated,
                PanelAction::Translation,
            ))
            .child(self.lock(cx))
            .child(
                control("close")
                    .child(icon(Icon::Close, false).size(px(14.)))
                    .on_click(|_, win, _| win.remove_window()),
            );
        bar.child(left).child(center).child(right)
    }
    pub(super) fn lock(&self, cx: &Context<Panel>) -> Stateful<Div> {
        control("lock")
            .child(
                icon(
                    if self.locked {
                        Icon::Locked
                    } else {
                        Icon::Unlocked
                    },
                    false,
                )
                .size(px(15.)),
            )
            .on_click(cx.listener(|this, _, win, cx| {
                if let Body::Lyric(d) = &mut this.body {
                    d.toggle(win, cx)
                }
            }))
    }
}
