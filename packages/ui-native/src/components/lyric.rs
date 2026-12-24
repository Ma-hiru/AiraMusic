use super::player::dispatch;
use crate::{
    model::player::{LyricLine, PlayerCommand},
    state::GlobalState,
};
use gpui::{prelude::*, *};

pub const HEIGHT: f32 = 178.;

pub fn active_line(lines: &[LyricLine], seconds: f64) -> Option<usize> {
    lines
        .partition_point(|l| l.seconds <= seconds)
        .checked_sub(1)
}

/// 原生逐行歌词。仅在跨行或歌词替换时重绘，跳播与回退都由同一条时间轴定位。
pub struct Lyric {
    active: Option<usize>,
}
impl Lyric {
    fn locate(cx: &App) -> Option<usize> {
        active_line(GlobalState::lyrics(cx), GlobalState::progress(cx).seconds)
    }
    pub fn new(cx: &mut Context<Self>) -> Self {
        GlobalState::observe_theme(cx, |_, cx| cx.notify()).detach();
        GlobalState::observe_progress(cx, |this, cx| {
            let next = Self::locate(cx);
            if this.active != next {
                this.active = next;
                cx.notify();
            }
        })
        .detach();
        GlobalState::observe_lyrics(cx, |this, cx| {
            this.active = Self::locate(cx);
            cx.notify();
        })
        .detach();
        Self {
            active: Self::locate(cx),
        }
    }
}
impl Render for Lyric {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let lines = GlobalState::lyrics(cx);
        let mut panel = div()
            .flex()
            .flex_col()
            .h(px(HEIGHT))
            .text_center()
            .flex_shrink_0()
            .px(px(10.))
            .justify_center()
            .gap(px(5.))
            .border_t_1()
            .border_color(GlobalState::colors(cx).outline.opacity(0.32))
            .overflow_hidden();
        if lines.is_empty() {
            return panel.child(div().text_sm().opacity(0.6).child("暂无歌词"));
        }
        // 保留首尾空行，首句和末句也始终落在中线；翻译只占用当前行内部的空间。
        let center = self.active.unwrap_or_default();
        for slot in 0..3 {
            let height = px(if slot == 1 { 64. } else { 38. });
            let Some(ix) = (center + slot).checked_sub(1).filter(|&i| i < lines.len()) else {
                panel = panel.child(div().h(height));
                continue;
            };
            let line = &lines[ix];
            let active = self.active == Some(ix);
            let seconds = line.seconds;
            let id = GlobalState::id(cx);
            panel = panel.child(
                div()
                    .id(("line", ix))
                    .h(height)
                    .flex()
                    .flex_col()
                    .justify_center()
                    .w_full()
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

#[::core::prelude::v1::test]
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
