use super::{Panel, artwork, notify};
use crate::components::icon::{Icon, icon};
use crate::{
    components::{
        player::*,
        smooth_scroll::{SmoothScroll, wheel_layer},
        track_links,
    },
    ipc::model::NotifyDetailData as Detail,
    model::{
        panel::{PanelAction, PanelKind},
        player::PlayerCommand,
    },
    state::GlobalState,
};
use gpui::{prelude::*, *};
use std::{sync::Arc, time::Duration};

pub(super) struct Tray {
    handle: ScrollHandle,
    wheel: SmoothScroll,
    copied: Option<&'static str>,
    clear: Option<Task<()>>,
    progress: Entity<Elapsed>,
}

struct Elapsed;
impl Render for Elapsed {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = GlobalState::progress(cx);
        div()
            .flex()
            .items_center()
            .gap(px(8.))
            .w_full()
            .child(
                div()
                    .flex_1()
                    .child(meter(p.ratio(), GlobalState::accent(cx))),
            )
            .child(
                div()
                    .text_size(px(9.))
                    .font_weight(FontWeight::SEMIBOLD)
                    .text_color(GlobalState::colors(cx).muted)
                    .child(time(p.seconds)),
            )
    }
}
enum Command {
    Play(PlayerCommand),
    Detail(Detail),
    Copy(String),
    Window(PanelAction),
}
impl Tray {
    pub fn new(cx: &mut Context<Panel>) -> Self {
        let progress = cx.new(|cx| {
            GlobalState::observe_progress(cx, |_, cx| cx.notify()).detach();
            Elapsed
        });
        Self {
            handle: ScrollHandle::new(),
            wheel: Default::default(),
            copied: None,
            clear: None,
            progress,
        }
    }

    pub fn layout(
        &mut self,
        session: u32,
        art: Option<Arc<RenderImage>>,
        win: &Window,
        cx: &Context<Panel>,
    ) -> Div {
        self.wheel.advance(&self.handle, win, cx);
        let colors = GlobalState::colors(cx);
        let track = GlobalState::track(cx);
        let id = GlobalState::id(cx);
        let playing = GlobalState::playback(cx).playing;
        let title = track.map(|t| t.title.clone()).unwrap_or_default();
        let artist = track
            .map(|t| {
                t.artists
                    .iter()
                    .map(|a| a.name.as_str())
                    .collect::<Vec<_>>()
                    .join(" / ")
            })
            .unwrap_or_default();
        let album = track.map(|t| t.album.name.clone()).unwrap_or_default();
        let header = div()
            .w_full()
            .h(px(66.))
            .flex()
            .items_center()
            .rounded(px(8.))
            .bg(white().opacity(0.09))
            .border_1()
            .border_color(white().opacity(0.14))
            .px(px(10.))
            .gap(px(12.))
            .child(artwork(art, true, cx))
            .child(
                div()
                    .min_w_0()
                    .flex_1()
                    .flex()
                    .flex_col()
                    .gap(px(0.))
                    .child(
                        div()
                            .truncate()
                            .line_height(px(16.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_size(px(12.))
                            .child(if title.is_empty() {
                                "暂无播放".into()
                            } else {
                                title.clone()
                            }),
                    )
                    .child(
                        div()
                            .truncate()
                            .text_size(px(10.))
                            .line_height(px(12.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .text_color(colors.muted)
                            .child(if artist.is_empty() {
                                album.clone()
                            } else {
                                artist.clone()
                            }),
                    )
                    .child(div().mt(px(6.)).child(self.progress.clone())),
            );
        let copy = |s: String| (!s.is_empty()).then_some(Command::Copy(s));
        let copy_icon = Icon::Copy;
        let actions = [
            (
                if playing { "暂停" } else { "播放" },
                if playing { Icon::Pause } else { Icon::Play },
                Some(Command::Play(PlayerCommand::Toggle)),
            ),
            (
                "上一首",
                Icon::Previous,
                Some(Command::Play(PlayerCommand::Previous)),
            ),
            (
                "下一首",
                Icon::Next,
                Some(Command::Play(PlayerCommand::Next)),
            ),
            (
                "查看歌手",
                Icon::Artist,
                track
                    .and_then(|t| t.artists.iter().find(|a| a.id > 0))
                    .map(|a| Command::Detail(Detail::Artist(a.id))),
            ),
            (
                "查看专辑",
                Icon::Album,
                track
                    .filter(|t| t.album.id > 0)
                    .map(|t| Command::Detail(Detail::Album(t.album.id))),
            ),
            (
                "查看评论",
                Icon::Comments,
                id.map(|_| Command::Window(PanelAction::Comments)),
            ),
            ("复制歌名", copy_icon, copy(title)),
            ("复制歌手名", copy_icon, copy(artist)),
            ("复制专辑名", copy_icon, copy(album)),
            (
                "打开主窗口",
                Icon::ShowMain,
                Some(Command::Window(PanelAction::ShowMain)),
            ),
            (
                "重启",
                Icon::Restart,
                Some(Command::Window(PanelAction::Restart)),
            ),
            ("退出", Icon::Quit, Some(Command::Window(PanelAction::Quit))),
        ];
        let mut list = div()
            .id("tray-items")
            .track_scroll(&self.handle)
            .size_full()
            .overflow_y_scroll()
            .p(px(10.))
            .child(header);
        for (i, (title, glyph, cmd)) in actions.into_iter().enumerate() {
            if i % 3 == 0 {
                list = list.child(
                    div()
                        .mx(px(8.))
                        .my(px(6.))
                        .h(px(1.))
                        .bg(white().opacity(0.14)),
                );
            } else {
                list = list.child(div().h(px(2.)));
            }
            let color = if i >= 10 {
                rgb(0xff796b).into()
            } else if i == 0 {
                colors.ink
            } else {
                colors.text
            };
            let row = div()
                .id(("menu", i))
                .flex()
                .w_full()
                .h(px(32.))
                .items_center()
                .gap(px(8.))
                .rounded(px(6.))
                .relative()
                .when(i == 0, |r| r.bg(colors.fill))
                .px(px(8.))
                .text_color(color)
                .text_size(px(12.))
                .font_weight(FontWeight::SEMIBOLD)
                .when(cmd.is_some(), |r| {
                    r.child(crate::components::feedback::Feedback::overlay(
                        color.opacity(0.12),
                        6.,
                    ))
                })
                .child(icon(glyph, false).size(px(16.)).text_color(color))
                .child(if self.copied == Some(title) {
                    "已复制"
                } else {
                    title
                });
            let row = if let Some(cmd) = cmd {
                row.cursor_pointer()
                    .on_click(cx.listener(move |this, _, win, cx| match &cmd {
                        Command::Play(cmd) => dispatch(cmd.clone(), cx),
                        Command::Detail(detail) => {
                            track_links::open(detail.clone(), cx);
                            win.remove_window();
                        }
                        Command::Window(action) => {
                            notify(PanelKind::Tray, session, id, *action, cx);
                            win.remove_window();
                        }
                        Command::Copy(value) => {
                            cx.write_to_clipboard(ClipboardItem::new_string(value.clone()));
                            if let super::Body::Tray(t) = &mut this.body {
                                t.copied = Some(title);
                                t.clear = Some(cx.spawn(async move |this, cx| {
                                    cx.background_executor()
                                        .timer(Duration::from_millis(900))
                                        .await;
                                    let _ = this.update(cx, |this, cx| {
                                        if let super::Body::Tray(t) = &mut this.body {
                                            t.copied = None;
                                            cx.notify()
                                        }
                                    });
                                }));
                                cx.notify();
                            }
                        }
                    }))
            } else {
                row.opacity(0.38)
            };
            list = list.child(row);
        }
        div()
            .relative()
            .size_full()
            .bg(colors.surface.opacity(0.66))
            .rounded(px(12.))
            .border_1()
            .border_color(colors.text.opacity(0.15))
            .text_color(colors.text)
            .child(list)
            .child(wheel_layer(cx.listener(|this, e, _, cx| {
                if let super::Body::Tray(t) = &mut this.body {
                    t.wheel.scroll(&t.handle, e, 20., cx);
                    cx.notify();
                }
            })))
    }
}
