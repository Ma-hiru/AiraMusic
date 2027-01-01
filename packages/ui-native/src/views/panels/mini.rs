use super::{Panel, artwork, notify, window::drag};
use crate::components::icon::{Icon, icon};
use crate::{
    components::{marquee::Marquee, player::*, track_links, wave_progress::WaveProgress},
    model::{
        panel::{MiniState, PanelAction, PanelKind},
        player::{PlayerCommand as Cmd, Repeat},
    },
    state::GlobalState,
};
use gpui::{prelude::*, *};
use std::sync::Arc;

const TAG_PADDING: f32 = 4.;

fn tag_widths(measured: f32) -> (f32, f32) {
    let text = measured.min(86. - TAG_PADDING * 2.);
    // 右栏要容纳两个按钮，短标签本身不必撑满整栏。
    let column = (text + TAG_PADDING * 2.).max(50.);
    (text, column)
}

pub(super) struct Mini {
    pub progress: Entity<WaveProgress>,
    pub state: MiniState,
    title: Marquee,
    subtitle: Marquee,
    artists: Marquee,
    logo: Arc<RenderImage>,
    tag: Marquee,
}
impl Mini {
    pub fn new(win: &mut Window, cx: &mut Context<Panel>) -> Self {
        Self {
            progress: cx.new(|cx| WaveProgress::mini(win, cx)),
            state: Default::default(),
            title: Marquee::new("mini-title", 13., true),
            subtitle: Marquee::new("mini-sub", 10., false),
            artists: Marquee::new("mini-byline", 10., false),
            logo: crate::components::icon::brand(cx, win.scale_factor()),
            tag: Marquee::new("mini-tag", 10., true),
        }
    }
    pub fn changed(&mut self) {
        self.state.tag.clear();
        self.title = Marquee::new("mini-title", 13., true);
        self.subtitle = Marquee::new("mini-sub", 10., false);
        self.artists = Marquee::new("mini-byline", 10., false);
    }
    fn info(&self, width: f32, win: &Window, cx: &App) -> Div {
        let mut info = div()
            .flex()
            .flex_col()
            .justify_center()
            .w(px(width))
            .h(px(44.));
        let Some(t) = GlobalState::track(cx) else {
            return info.text_size(px(13.)).child("暂无播放");
        };
        let alias = if t.translate_title.is_empty() {
            &t.alias_title
        } else {
            &t.translate_title
        };
        info = info.child(self.title.row(&t.title, width, win, cx));
        if !alias.is_empty() {
            info = info.child(self.subtitle.row(alias, width, win, cx).opacity(0.85));
        }
        info.child(track_links::byline(&self.artists, t, true, width, win, cx).opacity(0.8))
    }
    fn controls(&self, session: u32, cx: &App) -> Div {
        let p = GlobalState::playback(cx);
        let colors = GlobalState::colors(cx);
        let track_id = GlobalState::id(cx);
        let ctl = |id, active| {
            button(id)
                .size(px(24.))
                .when(active, |b| b.bg(white().opacity(0.22)))
        };
        let play = |id, glyph: Icon, fill, active, cmd: Option<Cmd>| {
            let mut b = ctl(id, active).child(icon(glyph, fill).size(px(15.)).text_color(
                if id == "like" && active {
                    colors.heart
                } else {
                    white()
                },
            ));
            if let Some(cmd) = cmd {
                b = b.on_click(move |_, _, cx| dispatch(cmd.clone(), cx))
            } else {
                b = b.opacity(0.4).cursor_default();
            }
            b
        };
        let action = |id, active, action| {
            ctl(id, active)
                .on_click(move |_, _, cx| notify(PanelKind::Mini, session, track_id, action, cx))
        };
        let repeat = if p.repeat == Repeat::One {
            Icon::RepeatOne
        } else {
            Icon::Repeat
        };
        div()
            .flex()
            .items_center()
            .justify_between()
            .w_full()
            .child(
                div()
                    .flex()
                    .gap(px(4.))
                    .child(play(
                        "prev",
                        Icon::Previous,
                        true,
                        false,
                        (!self.state.fm).then_some(Cmd::Previous),
                    ))
                    .child(play(
                        "play",
                        if p.playing { Icon::Pause } else { Icon::Play },
                        true,
                        true,
                        Some(Cmd::Toggle),
                    ))
                    .child(play("next", Icon::Next, true, false, Some(Cmd::Next))),
            )
            .child(
                div()
                    .flex()
                    .gap(px(4.))
                    .child(play(
                        "shuffle",
                        if p.shuffle {
                            Icon::Shuffle
                        } else {
                            Icon::Order
                        },
                        false,
                        p.shuffle,
                        p.mode_enabled.then_some(Cmd::Shuffle),
                    ))
                    .child(play(
                        "repeat",
                        repeat,
                        false,
                        p.repeat != Repeat::Off,
                        Some(Cmd::CycleRepeat),
                    ))
                    .child(play(
                        "like",
                        Icon::Heart,
                        p.liked,
                        p.liked,
                        track_id.filter(|_| p.like_enabled).map(Cmd::Heart),
                    ))
                    .child(
                        action("queue", self.state.queue, PanelAction::Queue)
                            .child(icon(Icon::Queue, false).size(px(15.))),
                    )
                    .child(
                        action("comments", self.state.comments, PanelAction::Comments)
                            .child(icon(Icon::Comments, false).size(px(15.))),
                    )
                    .child(
                        action("lyrics", self.state.lyrics, PanelAction::Desktop)
                            .text_size(px(12.))
                            .font_weight(FontWeight::BOLD)
                            .child("词"),
                    ),
            )
    }
    pub fn layout(
        &self,
        session: u32,
        art: Option<Arc<RenderImage>>,
        win: &Window,
        cx: &Context<Panel>,
    ) -> Div {
        let tag = &self.state.tag;
        let (text_width, column_width) = tag_widths(self.tag.text_width(tag, win));
        let width = (win.viewport_size().width.as_f32()
            - 2. * super::window::PANEL_INSET
            - 80.
            - column_width)
            .max(50.);
        let buttons = div()
            .flex()
            .gap(px(2.))
            .child(
                button("focus")
                    .size(px(22.))
                    .child(
                        img(self.logo.clone())
                            .size(px(16.))
                            .object_fit(ObjectFit::Contain),
                    )
                    .on_click(move |_, _, cx| {
                        notify(PanelKind::Mini, session, None, PanelAction::Focus, cx)
                    }),
            )
            .child(
                button("back")
                    .size(px(22.))
                    .child(icon(Icon::Close, false).size(px(15.)))
                    .on_click(|_, win, _| win.remove_window()),
            );
        let actions = div()
            .flex()
            .flex_col()
            .items_end()
            .justify_between()
            .w(px(column_width))
            .h(px(44.))
            .child(buttons)
            .when(!tag.is_empty(), |d| {
                d.child(
                    div()
                        .rounded(px(4.))
                        .px(px(TAG_PADDING))
                        .bg(white().opacity(0.17))
                        .child(self.tag.row(tag, text_width, win, cx)),
                )
            });
        div()
            .relative()
            .size_full()
            .flex()
            .flex_col()
            .justify_center()
            .gap(px(4.))
            .px(px(10.))
            .text_color(white())
            .child(drag().absolute().top_0().left_0().right_0().h(px(6.)))
            .child(
                drag()
                    .absolute()
                    .top(px(6.))
                    .left(px(60.))
                    .right(px(column_width + 18.))
                    .h(px(28.)),
            )
            .child(
                div()
                    .flex()
                    .items_center()
                    .gap(px(8.))
                    .child(artwork(art, false, cx))
                    .child(self.info(width, win, cx))
                    .child(actions),
            )
            .child(
                self.progress
                    .clone()
                    .cached(StyleRefinement::default().w_full().h(px(12.))),
            )
            .child(self.controls(session, cx))
    }
}

#[cfg(test)]
mod tests {
    use super::tag_widths;

    #[test]
    fn tag_fits_its_text_without_stretching_to_the_button_width() {
        assert_eq!(tag_widths(0.), (0., 50.));
        assert_eq!(tag_widths(20.), (20., 50.));
        assert_eq!(tag_widths(40.), (40., 50.));
        assert_eq!(tag_widths(59.), (59., 67.));
        assert_eq!(tag_widths(120.), (78., 86.));
    }
}
