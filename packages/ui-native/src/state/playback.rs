use crate::model::player::{LyricLine, Playback, Progress};
use gpui::Global;
#[derive(Default)]
pub(super) struct PlaybackState(pub Playback);
impl Global for PlaybackState {}
#[derive(Default)]
pub(super) struct ProgressState(pub Progress);
impl Global for ProgressState {}
#[derive(Default)]
pub(super) struct LyricsState(pub Vec<LyricLine>);
impl Global for LyricsState {}
