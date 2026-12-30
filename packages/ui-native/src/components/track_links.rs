use super::{
    icon::{Icon, icon},
    player::*,
};
use crate::{
    ipc::{
        model::{IPCTransport, IPCTransportNotifyData, NotifyDetailData as Detail},
        std_io::IPCWithStdIO,
    },
    model::track::Track,
    state::GlobalState,
};
use gpui::{prelude::*, *};
pub fn open(detail: Detail, cx: &mut App) {
    // 导航和点歌是互斥操作。详情仍可从灰掉的条目进入，永远不冒泡到整行播放。
    cx.stop_propagation();
    if let Err(e) = IPCWithStdIO::from_global(cx).notify(IPCTransportNotifyData::Detail(detail)) {
        tracing::warn!("track detail IPC: {e}");
    }
}
pub fn artists(track: &Track, accent: Hsla) -> Div {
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

pub fn art(track: &Track, side: f32, load: bool) -> Stateful<Div> {
    let id = track.id;
    let tile = if load {
        cover(track, side)
    } else {
        cover_frame(side).child(icon(Icon::Music, false))
    };
    tile.id("art-detail")
        .when(!track.album.pic_url.is_empty() && id > 0, |d| {
            d.cursor_pointer()
                .hover(|s| s.opacity(0.8))
                .on_click(move |_, _, cx| open(Detail::Cover(id), cx))
        })
}
pub fn album_link(track: &Track, cx: &App) -> Stateful<Div> {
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

/// 通过同一行的字形计算可点击区域，避免不同字体下链接与跑马灯产生偏移。
pub fn byline(
    marquee: &super::marquee::Marquee,
    track: &Track,
    album: bool,
    width: f32,
    win: &Window,
    cx: &App,
) -> Stateful<Div> {
    let mut text = String::new();
    let mut links = Vec::new();
    let accent = GlobalState::accent(cx);
    let mut append = |sep: &str, name: &str, detail: Option<Detail>| {
        if name.trim().is_empty() {
            return;
        }
        if !text.is_empty() {
            text.push_str(sep)
        }
        let start = text.len();
        text.push_str(name);
        if let Some(detail) = detail {
            let index = links.len();
            let target = move |copy| {
                let detail = detail.clone();
                div()
                    .id(("byline", index * 2 + copy))
                    .cursor_pointer()
                    .hover(move |s| s.border_b_1().border_color(accent))
                    .on_click(move |_, _, cx| open(detail.clone(), cx))
            };
            links.push((start..text.len(), target));
        }
    };
    for a in &track.artists {
        append(" / ", &a.name, (a.id > 0).then_some(Detail::Artist(a.id)))
    }
    if album {
        append(
            " · ",
            &track.album.name,
            (track.album.id > 0).then_some(Detail::Album(track.album.id)),
        )
    }
    marquee.linked_row(&text, width, win, cx, links)
}
