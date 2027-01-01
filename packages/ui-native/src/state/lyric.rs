use super::GlobalState;
use crate::model::lyric::TimedLine;
use gpui::{App, Context, Global, Subscription};

#[derive(Default)]
pub(super) struct TimedLyricsState {
    pub lines: Vec<TimedLine>,
    pub tips: String,
}
impl Global for TimedLyricsState {}

impl GlobalState {
    pub fn set_timed_lyrics(cx: &mut App, mut lines: Vec<TimedLine>, tips: String) {
        lines.sort_by_key(|l| l.start);
        // Radio 和桌面歌词打开时都会补发同一份歌词，避免重置另一窗口的滚动和逐词动画。
        if Self::timed_lyrics(cx) != (lines.as_slice(), tips.as_str()) {
            cx.set_global(TimedLyricsState { lines, tips });
        }
    }
    pub fn timed_lyrics(cx: &App) -> (&[TimedLine], &str) {
        let state = cx.global::<TimedLyricsState>();
        (&state.lines, &state.tips)
    }
    pub fn observe_timed_lyrics<T: 'static>(
        cx: &mut Context<T>,
        f: impl FnMut(&mut T, &mut Context<T>) + 'static,
    ) -> Subscription {
        cx.observe_global::<TimedLyricsState>(f)
    }
}
