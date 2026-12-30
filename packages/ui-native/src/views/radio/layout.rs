use super::{Radio, notify};
use crate::components::icon::{Icon, icon};
use crate::libs::shortcut::matches;
use crate::{
    components::player::button, libs::panel, model::radio::RadioAction, state::GlobalState,
};
use gpui::{prelude::*, *};

fn drag() -> Div {
    panel::drag_handle(div())
        .cursor(CursorStyle::OpenHand)
        .on_mouse_down(MouseButton::Left, |event, win, cx| {
            panel::start_move(event, win, cx)
        })
}

impl Radio {
    fn key(&mut self, e: &KeyDownEvent, win: &mut Window, cx: &mut Context<Self>) {
        if let Some(idx) = self
            .settings
            .bindings
            .iter()
            .position(|b| matches(&e.keystroke, b))
        {
            notify(self.session, None, RadioAction::Shortcut(idx as u32), cx);
        } else if e.keystroke.key == "escape" {
            win.remove_window();
        } else {
            return;
        }
        cx.stop_propagation();
    }
}

impl Render for Radio {
    fn render(&mut self, win: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let size = win.viewport_size();
        let w = size.width.as_f32();
        let h = size.height.as_f32();
        let expanded = self.expanded;
        let player_width = (w * if expanded { 0.30 } else { 0.41 }).min(192.);
        let comments = if expanded { w * 0.30 } else { 0. };
        let lyric_width = (w - player_width - comments - 20.).max(1.);
        let height = (h - 36.).max(1.);
        let side = 140_f32
            .min((h - 136.).max(40.))
            .min((player_width - 24.).max(40.));
        let lyrics = self.lyrics.read(cx);
        if lyrics.width != lyric_width || lyrics.height != height {
            self.lyrics
                .update(cx, |l, cx| l.resize(lyric_width, height, cx));
        }
        let colors = GlobalState::colors(cx);
        self.surface
            .root(colors.surface)
            .relative()
            .text_color(colors.text)
            .track_focus(&self.focus)
            .on_key_down(cx.listener(Self::key))
            .child(
                self.background
                    .clone()
                    .cached(StyleRefinement::default().absolute().inset_0()),
            )
            .child(
                div()
                    .relative()
                    .flex()
                    .items_center()
                    .size_full()
                    .child(
                        div()
                            .w(px(player_width))
                            .flex_shrink_0()
                            .flex()
                            .justify_center()
                            .child(self.player(win, cx, side)),
                    )
                    .child(
                        self.lyrics.clone().cached(
                            StyleRefinement::default()
                                .w(px(lyric_width))
                                .h(px(height))
                                .flex_shrink_0(),
                        ),
                    )
                    .when(expanded, |d| {
                        d.child(
                            div()
                                .ml(px(7.))
                                .w(px((comments - 10.).max(1.)))
                                .h(px(height))
                                .min_w_0()
                                .border_l_1()
                                .border_color(white().opacity(0.12))
                                .child(
                                    self.comments
                                        .clone()
                                        .cached(StyleRefinement::default().size_full()),
                                ),
                        )
                    }),
            )
            .child(drag().absolute().left_0().right(px(36.)).top_0().h(px(13.)))
            .child(
                drag()
                    .absolute()
                    .left_0()
                    .top(px(13.))
                    .bottom_0()
                    .w(px(((player_width - side) * 0.5).max(1.))),
            )
            .child(drag().absolute().left_0().right_0().bottom_0().h(px(10.)))
            .child(
                button("close-radio")
                    .absolute()
                    .right(px(6.))
                    .top(px(5.))
                    .size(px(22.))
                    .child(icon(Icon::Close, false).size(px(15.)))
                    .on_click(|_, win, _| win.remove_window()),
            )
            .child(
                button("toggle-panel")
                    .absolute()
                    .right(px(2.))
                    .top(px(h * 0.5 - 12.))
                    .size(px(24.))
                    .child(Icon::ChevronRight.turn(!expanded, 16.))
                    .on_click(cx.listener(|this, _, win, cx| this.panel(!this.expanded, win, cx))),
            )
    }
}
