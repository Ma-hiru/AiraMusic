use crate::model::track::Track;
use gpui::Global;
#[derive(Default)]
pub(super) struct TrackState(pub Option<Track>);
impl Global for TrackState {}
#[derive(Default)]
pub(super) struct RecentState(pub Vec<Track>);
impl Global for RecentState {}
