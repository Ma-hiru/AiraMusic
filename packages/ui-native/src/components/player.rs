use crate::{
    ipc::{
        model::{IPCTransport, IPCTransportNotifyData},
        std_io::IPCWithStdIO,
    },
    libs::covers::cover_uri,
    model::{player::PlayerCommand, track::Track},
    state::GlobalState,
};
use gpui::{prelude::*, *};
use std::{cell::Cell, rc::Rc};

pub fn dispatch(command: PlayerCommand, cx: &mut App) {
    if let Err(e) = IPCWithStdIO::from_global(cx).notify(IPCTransportNotifyData::Player(command)) {
        tracing::warn!("player IPC: {e}");
    }
}
pub fn icon(path: &str, filled: bool) -> Svg {
    let fill = if filled { "currentColor" } else { "none" };
    svg().text_color(white()).size(px(18.)).data(format!(r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" fill="{fill}"><path d="{path}"/></svg>"#).as_bytes())
}
pub const HEART: &str = "M12 21 3 12C-3 4 7 0 12 7 17 0 27 4 21 12Z";
pub fn button(id: &'static str) -> Stateful<Div> {
    button_base(id).hover(|s| s.bg(white().opacity(0.14)))
}
fn button_base(id: &'static str) -> Stateful<Div> {
    div()
        .id(id)
        .size(px(32.))
        .rounded_full()
        .flex()
        .items_center()
        .justify_center()
        .cursor_pointer()
}
pub fn controls(cx: &App) -> Div {
    control_row(cx, false)
}
pub fn compact_controls(cx: &App) -> Div {
    control_row(cx, true)
}
fn control_row(cx: &App, compact: bool) -> Div {
    let colors = GlobalState::colors(cx);
    let button = |id| button(id).when(compact, |b| b.size(px(26.)));
    let state = GlobalState::playback(cx);
    let playing = state.playing;
    let id = GlobalState::id(cx);
    let enabled = state.like_enabled && id.is_some();
    let mut heart = button("heart").child(icon(HEART, state.liked).text_color(if state.liked {
        colors.heart
    } else {
        colors.text
    }));
    if let Some(id) = id.filter(|_| enabled) {
        heart = heart.on_click(move |_, _, cx| dispatch(PlayerCommand::Heart(id), cx));
    } else {
        heart = heart.opacity(0.35).cursor_default();
    }
    div()
        .flex()
        .items_center()
        .gap(px(if compact { 9. } else { 3. }))
        .text_color(white())
        .child(
            button("prev")
                .child(icon("M5 5v14M19 5 8 12l11 7Z", true))
                .on_click(|_, _, cx| dispatch(PlayerCommand::Previous, cx)),
        )
        .child(
            button_base("toggle")
                .when(compact, |b| b.size(px(26.)))
                .bg(colors.fill)
                .hover(move |s| s.bg(colors.fill_hover))
                .active(move |s| s.bg(colors.fill_active))
                .child(
                    icon(
                        if playing {
                            "M6 5h3v14H6zM15 5h3v14h-3z"
                        } else {
                            "M6 4l13 8-13 8Z"
                        },
                        true,
                    )
                    .text_color(colors.ink),
                )
                .on_click(|_, _, cx| dispatch(PlayerCommand::Toggle, cx)),
        )
        .child(
            button("next")
                .child(icon("M19 5v14M5 5l11 7-11 7Z", true))
                .on_click(|_, _, cx| dispatch(PlayerCommand::Next, cx)),
        )
        .child(heart)
}

pub fn cover(track: &Track, side: f32) -> Div {
    let mut base = cover_frame(side);
    if let Some(url) = cover_uri(track.id, &track.album.pic_url) {
        base = base.child(
            img(url)
                .id("art")
                .rounded_md()
                .size_full()
                .object_fit(ObjectFit::Cover)
                .with_fallback(|| div().child("♫").into_any_element()),
        );
    } else {
        base = base.child("♫");
    }
    base
}
pub fn cover_frame(side: f32) -> Div {
    div()
        .size(px(side))
        .rounded_md()
        .flex_shrink_0()
        .overflow_hidden()
        .bg(white().opacity(0.09))
        .flex()
        .items_center()
        .justify_center()
}
pub fn info(track: &Track, cx: &App) -> Div {
    let artists = track
        .artists
        .iter()
        .map(|a| a.name.as_str())
        .collect::<Vec<_>>()
        .join(" / ");
    track_info(track, artists, cx)
}
pub fn track_info(track: &Track, artists: impl IntoElement, cx: &App) -> Div {
    div()
        .flex_1()
        .min_w_0()
        .overflow_hidden()
        .flex()
        .flex_col()
        .gap(px(1.))
        .child(
            div()
                .truncate()
                .text_size(px(14.))
                .line_height(px(19.))
                .font_weight(FontWeight::SEMIBOLD)
                .child(track.title.clone()),
        )
        .child(
            div()
                .truncate()
                .text_size(px(12.))
                .line_height(px(16.))
                .text_color(GlobalState::colors(cx).muted)
                .child(artists),
        )
}
pub fn time(seconds: f64) -> String {
    let n = seconds.max(0.) as u64;
    format!("{}:{:02}", n / 60, n % 60)
}

pub fn meter(ratio: f32, color: Hsla) -> Div {
    div()
        .w_full()
        .h(px(4.))
        .rounded_full()
        .overflow_hidden()
        .bg(white().opacity(0.18))
        .child(
            div()
                .h_full()
                .rounded_full()
                .w(relative(ratio.clamp(0., 1.)))
                .bg(color),
        )
}

/// 进度独立订阅，避免每次 timeupdate 都重建虚拟队列、封面或通知标题。
pub struct ProgressBar;
impl ProgressBar {
    pub fn new(cx: &mut Context<Self>) -> Self {
        GlobalState::observe_theme(cx, |_, cx| cx.notify()).detach();
        GlobalState::observe_progress(cx, |_, cx| cx.notify()).detach();
        Self
    }
}
impl Render for ProgressBar {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let p = GlobalState::progress(cx);
        let id = p.track_id;
        let duration = p.duration;
        let bounds = Rc::new(Cell::new(Bounds::<Pixels>::default()));
        let measured = bounds.clone();
        div()
            .flex()
            .items_center()
            .gap(px(9.))
            .w_full()
            .h(px(20.))
            .text_size(px(11.))
            .text_color(GlobalState::colors(cx).muted)
            .child(time(p.seconds))
            .child(
                div()
                    .id("seek")
                    .flex_1()
                    .h_full()
                    .relative()
                    .flex()
                    .items_center()
                    .cursor_pointer()
                    .child(meter(p.ratio(), GlobalState::colors(cx).fill))
                    .child(
                        canvas(move |area, _, _| measured.set(area), |_, _, _, _| {})
                            .absolute()
                            .inset_0(),
                    )
                    .on_click(move |e, _, cx| {
                        let area = bounds.get();
                        if duration > 0.
                            && area.size.width > px(0.)
                            && GlobalState::id(cx) == Some(id)
                        {
                            let percent = 100.
                                * ((e.position().x - area.left()) / area.size.width).clamp(0., 1.)
                                    as f64;
                            dispatch(
                                PlayerCommand::Seek {
                                    track_id: id,
                                    percent,
                                },
                                cx,
                            );
                        }
                    }),
            )
            .child(time(duration))
    }
}
