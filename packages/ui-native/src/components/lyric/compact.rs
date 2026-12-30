use super::scroll::Follow;
use crate::components::player::dispatch;
use crate::{
    model::player::{LyricLine, PlayerCommand},
    state::GlobalState,
};
use gpui::{prelude::*, *};
use std::time::Instant;

pub const HEIGHT: f32 = 178.;
const STEP: f32 = 57.;

pub fn active_line(lines: &[LyricLine], seconds: f64) -> Option<usize> {
    lines
        .partition_point(|l| l.seconds <= seconds)
        .checked_sub(1)
}

/// Spotlight 紧凑歌词。仅在跨行、手动滚动或切换歌词时启动动画。
pub struct Lyric {
    active: Option<usize>,
    follow: Follow,
    immediate: bool,
}
impl Lyric {
    fn locate(cx: &App) -> Option<usize> {
        active_line(GlobalState::lyrics(cx), GlobalState::progress(cx).seconds)
    }
    pub fn new(cx: &mut Context<Self>) -> Self {
        GlobalState::observe_theme(cx, |_, cx| cx.notify()).detach();
        GlobalState::observe_progress(cx, |this, cx| {
            let next = Self::locate(cx);
            if GlobalState::progress(cx).immediate {
                this.follow.reset();
                this.immediate = true;
            }
            if this.active != next || this.immediate {
                this.active = next;
                cx.notify();
            }
        })
        .detach();
        GlobalState::observe_lyrics(cx, |this, cx| {
            this.follow.reset();
            this.immediate = true;
            this.active = Self::locate(cx);
            cx.notify();
        })
        .detach();
        Self {
            active: Self::locate(cx),
            follow: Follow::default(),
            immediate: true,
        }
    }
}
impl Render for Lyric {
    fn render(&mut self, win: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let lines = GlobalState::lyrics(cx);
        let mut panel = div()
            .relative()
            .flex()
            .flex_col()
            .h(px(HEIGHT))
            .text_center()
            .flex_shrink_0()
            .px(px(10.))
            .justify_center()
            .on_scroll(cx.listener(|this, event, _, cx| {
                let max = GlobalState::lyrics(cx).len().saturating_sub(1) as f32 * STEP;
                this.follow.scroll(event, max, cx, |this| &mut this.follow);
            }))
            .border_t_1()
            .border_color(GlobalState::colors(cx).outline.opacity(0.32))
            .overflow_hidden();
        if lines.is_empty() {
            return panel.child(div().text_sm().opacity(0.6).child("暂无歌词"));
        }
        let target = self.active.unwrap_or_default() as f32 * STEP;
        let immediate = self.immediate || cx.reduce_motion() || !win.is_visible();
        let (offset, scrolling) = self.follow.position(target, Instant::now(), immediate);
        self.immediate = false;
        if scrolling {
            win.request_animation_frame();
        }
        // 固定行中心间距，翻译只占当前行内部的空间。上下各多绘制一行用于过渡。
        let first = ((offset / STEP) as usize).saturating_sub(2);
        for (ix, line) in lines.iter().enumerate().skip(first).take(6) {
            let y = ix as f32 * STEP - offset;
            if y.abs() >= HEIGHT * 0.5 + STEP * 0.5 {
                continue;
            }
            let active = self.active == Some(ix);
            let seconds = line.seconds;
            let id = GlobalState::id(cx);
            panel = panel.child(
                div()
                    .id(("line", ix))
                    .absolute()
                    .left(px(10.))
                    .right(px(10.))
                    .top(px((HEIGHT - STEP) * 0.5 + y))
                    .h(px(STEP))
                    .opacity(((HEIGHT * 0.5 - y.abs()) / 25.).clamp(0., 1.))
                    .flex()
                    .flex_col()
                    .justify_center()
                    .cursor_pointer()
                    .text_color(if active {
                        GlobalState::accent(cx)
                    } else {
                        GlobalState::colors(cx).muted.opacity(0.8)
                    })
                    .hover(|s| s.text_color(white()))
                    .child(
                        div()
                            .text_size(px(if active { 18. } else { 14. }))
                            .truncate()
                            .child(line.text.clone()),
                    )
                    .when(active && !line.translation.is_empty(), |d| {
                        d.child(
                            div()
                                .text_size(px(12.))
                                .truncate()
                                .opacity(0.82)
                                .child(line.translation.clone()),
                        )
                    })
                    .on_click(move |_, _, cx| {
                        let p = GlobalState::progress(cx);
                        if Some(p.track_id) == id && p.duration > 0. {
                            dispatch(
                                PlayerCommand::Seek {
                                    track_id: p.track_id,
                                    percent: (seconds * 100. / p.duration).clamp(0., 100.),
                                },
                                cx,
                            );
                        }
                    }),
            );
        }
        panel
    }
}

#[cfg(test)]
mod tests {
    use super::{LyricLine, active_line};

    #[test]
    fn find_line_after_seek() {
        let lines = [1.2, 3., 5.].map(|seconds| LyricLine {
            seconds,
            text: "歌".into(),
            translation: String::new(),
        });
        assert_eq!(active_line(&lines, 5.), Some(2));
        assert_eq!(active_line(&lines, 1.3), Some(0));
        assert_eq!(active_line(&lines, 0.), None);
        assert_eq!(active_line(&[], 100.), None);
    }
}
