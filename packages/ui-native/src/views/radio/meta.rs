use super::Radio;
use crate::components::icon::{Icon, icon};
use crate::{
    components::{
        marquee::Marquee,
        player::*,
        track_links::{byline, open},
    },
    ipc::model::NotifyDetailData as Detail,
    model::player::PlayerCommand as Cmd,
    state::GlobalState,
};
use gpui::{prelude::*, *};

pub(super) struct Titles {
    album: Marquee,
    title: Marquee,
    artists: Marquee,
}
impl Default for Titles {
    fn default() -> Self {
        Self {
            album: Marquee::new("album", 10., false).centered(),
            title: Marquee::new("title", 12., true).centered(),
            artists: Marquee::new("artists", 10., false),
        }
    }
}

pub struct Remaining(u32);
impl Remaining {
    fn seconds(cx: &App) -> u32 {
        let p = GlobalState::progress(cx);
        (p.duration - p.seconds).max(0.) as u32
    }
    pub fn new(cx: &mut Context<Self>) -> Self {
        GlobalState::observe_progress(cx, |this, cx| {
            let next = Self::seconds(cx);
            if this.0 != next {
                this.0 = next;
                cx.notify();
            }
        })
        .detach();
        Self(Self::seconds(cx))
    }
}
impl Render for Remaining {
    fn render(&mut self, _: &mut Window, _: &mut Context<Self>) -> impl IntoElement {
        div()
            .flex_shrink_0()
            .whitespace_nowrap()
            .text_right()
            .text_size(px(10.))
            .line_height(px(14.))
            .opacity(0.76)
            .child(format!("-{}", time(f64::from(self.0))))
    }
}

impl Radio {
    pub(super) fn player(&self, win: &mut Window, cx: &Context<Self>, side: f32) -> Div {
        let colors = GlobalState::colors(cx);
        let state = GlobalState::playback(cx);
        let mut panel = div()
            .w(px(side))
            .flex_shrink_0()
            .flex()
            .flex_col()
            .items_center()
            .justify_center();
        let Some(track) = GlobalState::track(cx) else {
            return panel
                .child(cover_frame(side).child(icon(Icon::Music, false).size(px(28.))))
                .child(div().mt_2().text_sm().opacity(0.65).child("暂无播放"));
        };
        let id = track.id;
        let album = track.album.id;
        let title = if self.meta.title.is_empty() {
            &track.title
        } else {
            &self.meta.title
        };
        let subtitle = if self.meta.subtitle.is_empty() {
            &track.album.name
        } else {
            &self.meta.subtitle
        };
        let mut cover = cover_frame(side)
            .id("radio-cover")
            .shadow_lg()
            .cursor_pointer()
            .hover(|s| s.opacity(0.88))
            .on_click(move |_, _, cx| open(Detail::Cover(id), cx));
        cover = if let Some(art) = self.background.read(cx).cover() {
            cover.child(
                img(art)
                    .rounded_md()
                    .size_full()
                    .object_fit(ObjectFit::Cover),
            )
        } else {
            cover.child(icon(Icon::Music, false).size(px(28.)))
        };
        let count = self.likes.clone();
        let heart = div()
            .id("radio-heart")
            .flex()
            .items_center()
            .gap_1()
            .rounded(px(5.))
            .px_1()
            .h(px(18.))
            .text_size(px(9.))
            .when(state.like_enabled, |d| {
                d.cursor_pointer()
                    .hover(|s| s.bg(white().opacity(0.12)))
                    .on_click(move |_, _, cx| dispatch(Cmd::Heart(id), cx))
            })
            .when(!state.like_enabled, |d| d.opacity(0.45))
            .child(count)
            .child(
                icon(Icon::Heart, state.liked)
                    .size(px(13.))
                    .text_color(if state.liked { colors.heart } else { white() }),
            );
        panel = panel
            .child(
                self.titles
                    .album
                    .row(subtitle, side, win, cx)
                    .opacity(0.8)
                    .when(album > 0, |d| {
                        d.cursor_pointer()
                            .hover(|s| s.opacity(1.))
                            .on_click(move |_, _, cx| open(Detail::Album(album), cx))
                    }),
            )
            .child(self.titles.title.row(title, side, win, cx).mb(px(5.)))
            .child(cover)
            .child(
                div()
                    .mt(px(5.))
                    .flex()
                    .items_center()
                    .justify_between()
                    .w_full()
                    .child(
                        div()
                            .text_size(px(9.))
                            .font_weight(FontWeight::SEMIBOLD)
                            .when(!self.meta.quality.is_empty(), |d| {
                                d.bg(white().opacity(0.15))
                                    .rounded(px(3.))
                                    .px_1()
                                    .child(self.meta.quality.clone())
                            }),
                    )
                    .child(heart),
            )
            .child(
                self.progress.clone().cached(
                    StyleRefinement::default()
                        .w_full()
                        .h(px(16.))
                        .flex_shrink_0(),
                ),
            )
            .child(
                div()
                    .w_full()
                    .h(px(16.))
                    .flex()
                    .items_center()
                    .justify_between()
                    .child(byline(
                        &self.titles.artists,
                        track,
                        false,
                        (side - 40.).max(1.),
                        win,
                        cx,
                    ))
                    .child(self.remaining.clone()),
            );
        panel.child(self.controls(id, cx))
    }
}
