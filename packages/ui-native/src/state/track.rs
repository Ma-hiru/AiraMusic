use crate::model::track::Track;
use gpui::Global;

#[derive(Default)]
pub(super) struct TrackState {
    pub current: Option<Track>,
    initialized: bool,
}
impl Global for TrackState {}

impl TrackState {
    pub fn is_change(&self, id: i64) -> bool {
        self.initialized && self.current.as_ref().map(|track| track.id) != Some(id)
    }

    pub fn set(&mut self, track: Option<Track>) {
        // 第一次收到实际曲目只建立初始状态。后续清空队列不会重置初始化标记。
        self.initialized |= track.is_some();
        self.current = track;
    }
}

#[derive(Default)]
pub(super) struct RecentState(pub Vec<Track>);
impl Global for RecentState {}

#[test]
fn only_the_first_track_is_silent() {
    let mut state = TrackState::default();
    state.set(None);
    assert!(!state.is_change(1));
    let mut track = Track {
        id: 1,
        title: "First".into(),
        duration_ms: 0,
        alias_title: String::new(),
        translate_title: String::new(),
        artists: vec![],
        album: crate::model::track::Album {
            id: 1,
            name: String::new(),
            pic_url: String::new(),
        },
    };
    state.set(Some(track.clone()));
    assert!(!state.is_change(1));
    assert!(state.is_change(2));
    track.id = 2;
    state.set(Some(track));
    assert!(!state.is_change(2));
    assert!(state.is_change(3));
    state.set(None);
    assert!(state.is_change(2));
}
