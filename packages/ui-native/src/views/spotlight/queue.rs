use super::Spotlight;
use crate::{
    components::player::*,
    ipc::{
        model::{IPCTransport, IPCTransportNotifyData, NotifyDetailData as Detail},
        std_io::IPCWithStdIO,
    },
    model::{player::PlayerCommand, track::Track},
    state::GlobalState,
};
use gpui::{prelude::*, *};

fn open(detail: Detail, cx: &mut App) {
    // 导航和点歌是互斥操作。详情仍可从灰掉的条目进入，永远不冒泡到整行播放。
    cx.stop_propagation();
    if let Err(e) = IPCWithStdIO::from_global(cx).notify(IPCTransportNotifyData::Detail(detail)) {
        tracing::warn!("Spotlight detail IPC: {e}");
    }
}
pub(super) fn artists(track: &Track, accent: Hsla) -> Div {
    let mut row = div().flex().items_center().min_w_0().overflow_hidden();
    for (i, artist) in track
        .artists
        .iter()
        .filter(|a| !a.name.trim().is_empty())
        .enumerate()
    {
        let id = artist.id;
        if i > 0 {
            row = row.child(div().flex_shrink_0().opacity(0.55).px(px(3.)).child("/"));
        }
        row = row.child(
            div()
                .id(("artist", i))
                .min_w_0()
                .truncate()
                .when(id > 0, |d| {
                    d.cursor_pointer()
                        .hover(move |s| s.text_color(accent).underline())
                        .on_click(move |_, _, cx| open(Detail::Artist(id), cx))
                })
                .child(artist.name.clone()),
        );
    }
    row
}

pub(super) fn art(track: &Track, side: f32, load: bool) -> Stateful<Div> {
    let id = track.id;
    let tile = if load {
        cover(track, side)
    } else {
        cover_frame(side).child("♫")
    };
    tile.id("art-detail")
        .when(!track.album.pic_url.is_empty() && id > 0, |d| {
            d.cursor_pointer()
                .hover(|s| s.opacity(0.8))
                .on_click(move |_, _, cx| open(Detail::Cover(id), cx))
        })
}
pub(super) fn album_link(track: &Track, cx: &App) -> Stateful<Div> {
    let album = track.album.id;
    let colors = GlobalState::colors(cx);
    div()
        .id("album")
        .truncate()
        .text_size(px(12.))
        .text_color(colors.muted)
        .when(album > 0, |d| {
            d.cursor_pointer()
                .hover(move |s| s.text_color(colors.accent).underline())
                .on_click(move |_, _, cx| open(Detail::Album(album), cx))
        })
        .child(track.album.name.clone())
}

impl Spotlight {
    pub(super) fn row(&self, i: usize, cx: &App) -> Div {
        let index = self.results[i];
        let track = &GlobalState::tracks(cx)[index];
        let id = track.id;
        let available = GlobalState::playable(cx, index);
        let enabled = available == Some(true);
        let colors = GlobalState::colors(cx);
        let active = Some(id) == GlobalState::id(cx);
        let liked = if active {
            Some(GlobalState::playback(cx).liked)
        } else {
            GlobalState::liked(cx, index)
        };
        let number = format!("{:02}", index + 1);
        // 同一列的封面永远对齐。短序号在窄列里居中，长序号只缩放数字自身。
        let font_size = (42. / number.len() as f32).min(12.);
        let row = div()
            .id(("track", index))
            .h(px(51.))
            .w_full()
            .rounded_lg()
            .pl(px(3.))
            .pr(px(10.))
            .flex()
            .items_center()
            .gap(px(8.))
            .when(active, |s| s.bg(colors.selection))
            .when(!active && i == self.selected && enabled, |s| {
                s.bg(colors.hover)
            })
            .when(enabled, |s| {
                s.when(!active, |s| s.hover(move |s| s.bg(colors.hover)))
                    .cursor_pointer()
                    .on_click(move |event, _, cx| {
                        let command = if event.modifiers().shift {
                            PlayerCommand::PlayNext(id)
                        } else {
                            PlayerCommand::Play(id)
                        };
                        dispatch(command, cx);
                    })
            })
            .when(available == Some(false), |s| {
                s.opacity(0.42).cursor(CursorStyle::OperationNotAllowed)
            })
            .child(
                div()
                    .w(px(26.))
                    .flex_shrink_0()
                    .text_center()
                    .text_size(px(font_size))
                    .text_color(if active {
                        colors.accent
                    } else {
                        colors.muted.opacity(0.78)
                    })
                    .child(number),
            )
            .child(art(track, 37., self.covers.contains(i)))
            .child(track_info(track, artists(track, colors.accent), cx))
            .child(album_link(track, cx).max_w(px(160.)))
            .child(
                div()
                    .w(px(24.))
                    .flex_shrink_0()
                    .flex()
                    .justify_center()
                    .when_some(liked, |d, liked| {
                        d.child(icon(HEART, liked).size(px(15.)).text_color(if liked {
                            colors.heart
                        } else {
                            colors.muted.opacity(0.6)
                        }))
                    }),
            )
            .child(
                div()
                    .w(px(45.))
                    .flex_shrink_0()
                    .text_right()
                    .text_size(px(12.))
                    .text_color(if active { colors.accent } else { colors.muted })
                    .child(if track.duration_ms == 0 {
                        "--:--".to_string()
                    } else {
                        time(f64::from(track.duration_ms) / 1000.)
                    }),
            );
        // 间距包含在虚拟行的测量高度里，避免滚动后视觉位置与命中区逐行偏移。
        div().h(px(54.)).w_full().child(row)
    }
}
