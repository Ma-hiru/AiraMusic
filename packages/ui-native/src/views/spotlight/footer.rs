use super::Spotlight;
use crate::components::icon::{Icon, icon};
use crate::components::track_links::{album_link, art, artists};
use crate::model::player::{PlayerCommand, Repeat};
use crate::{components::player::*, state::GlobalState};
use gpui::{prelude::*, *};

impl Spotlight {
    pub(super) fn footer(&self, cx: &mut Context<Self>) -> Div {
        let colors = GlobalState::colors(cx);
        let state = GlobalState::playback(cx);
        let mut footer = div()
            .id("now-playing")
            .flex()
            .items_center()
            .gap(px(6.))
            .h(px(58.))
            .w_full();
        if let Some(track) = GlobalState::track(cx) {
            let byline = div()
                .flex()
                .items_center()
                .gap(px(5.))
                .min_w_0()
                .child(artists(track, colors.accent))
                .when(!track.album.name.is_empty(), |d| {
                    d.child("·")
                        .child(album_link(track, cx).max_w(relative(0.5)))
                });
            footer = footer
                .child(art(track, 46., true))
                .child(track_info(track, byline, cx));
        } else {
            footer = footer.child(div().flex_1().opacity(0.6).child("暂无播放"));
        }
        div()
            .flex()
            .flex_col()
            .flex_shrink_0()
            .border_t_1()
            .border_color(GlobalState::colors(cx).outline.opacity(0.32))
            .px(px(9.))
            .pt(px(6.))
            .child(
                footer
                    .child(controls(cx))
                    .child(mode_button(
                        "shuffle",
                        Icon::Shuffle,
                        state.shuffle,
                        PlayerCommand::Shuffle,
                        cx,
                    ))
                    .child(mode_button(
                        "repeat",
                        if state.repeat == Repeat::One {
                            Icon::RepeatOne
                        } else {
                            Icon::Repeat
                        },
                        state.repeat != Repeat::Off,
                        PlayerCommand::CycleRepeat,
                        cx,
                    ))
                    .child(
                        button("lyrics")
                            .child(Icon::ChevronDown.turn(self.expanded, 18.))
                            .on_click(cx.listener(|this, _, win, cx| {
                                this.toggle_lyrics(win, cx);
                            })),
                    ),
            )
            .child(self.progress.clone())
    }
}

fn mode_button(
    id: &'static str,
    glyph: Icon,
    active: bool,
    command: PlayerCommand,
    cx: &App,
) -> Stateful<Div> {
    let colors = GlobalState::colors(cx);
    let b = button(id)
        .child(icon(glyph, false).text_color(if active { colors.accent } else { colors.muted }))
        .when(active, |d| d.bg(colors.selection));
    if GlobalState::playback(cx).mode_enabled {
        b.on_click(move |_, _, cx| dispatch(command.clone(), cx))
    } else {
        b.opacity(0.35).cursor_default()
    }
}
