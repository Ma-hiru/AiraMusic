use super::{Radio, notify};
use crate::{
    components::{
        icon::{Icon, icon},
        player::{button, dispatch},
    },
    model::{
        player::{PlayerCommand as Cmd, Repeat},
        radio::{RadioAction, RadioMode},
    },
    state::GlobalState,
};
use gpui::{prelude::*, *};

impl Radio {
    pub(super) fn controls(&self, id: i64, cx: &App) -> Div {
        let colors = GlobalState::colors(cx);
        let state = GlobalState::playback(cx);
        let btn = |id, glyph, filled, enabled: bool, active| {
            button(id)
                .size(px(26.))
                .when(!enabled, |d| d.opacity(0.36).cursor_default())
                .child(icon(glyph, filled).size(px(17.)).text_color(if active {
                    colors.accent
                } else {
                    colors.text
                }))
        };
        let fm = self.meta.mode == RadioMode::Fm;
        let session = self.session;
        let mode = match self.meta.mode {
            RadioMode::Normal => btn(
                "shuffle",
                if state.shuffle {
                    Icon::Shuffle
                } else {
                    Icon::Order
                },
                false,
                true,
                state.shuffle,
            )
            .on_click(|_, _, cx| dispatch(Cmd::Shuffle, cx)),
            RadioMode::Fm => btn("dislike", Icon::Delete, false, true, false)
                .on_click(move |_, _, cx| notify(session, Some(id), RadioAction::Dislike, cx)),
            RadioMode::Intelligence => btn("intelligence", Icon::Intelligence, false, true, true)
                .on_click(move |_, _, cx| {
                    notify(session, Some(id), RadioAction::EndIntelligence, cx)
                }),
        };
        let repeat = if state.repeat == Repeat::One {
            Icon::RepeatOne
        } else {
            Icon::Repeat
        };
        let toggle = if self.meta.loading {
            Icon::Loading
        } else if state.playing {
            Icon::Pause
        } else {
            Icon::Play
        };
        div()
            .flex()
            .w_full()
            .mt(px(3.))
            .justify_between()
            .items_center()
            .child(
                btn("previous", Icon::Previous, true, !fm, false)
                    .when(!fm, |d| d.on_click(|_, _, cx| dispatch(Cmd::Previous, cx))),
            )
            .child(
                btn(
                    "toggle",
                    toggle,
                    !self.meta.loading,
                    !self.meta.loading,
                    false,
                )
                .bg(white().opacity(0.14))
                .when(!self.meta.loading, |d| {
                    d.on_click(|_, _, cx| dispatch(Cmd::Toggle, cx))
                }),
            )
            .child(
                btn("next", Icon::Next, true, true, false)
                    .on_click(|_, _, cx| dispatch(Cmd::Next, cx)),
            )
            .child(mode)
            .child(
                btn("repeat", repeat, false, true, state.repeat != Repeat::Off)
                    .when(state.repeat == Repeat::Off, |d| d.opacity(0.65))
                    .on_click(|_, _, cx| dispatch(Cmd::CycleRepeat, cx)),
            )
    }
}
