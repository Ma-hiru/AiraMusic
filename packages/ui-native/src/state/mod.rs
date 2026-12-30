mod lyric;
mod playback;
mod playlist;
mod theme;
mod track;

use crate::{
    ipc::model::ReceiveGlobalData as Data,
    model::{
        player::{LyricLine, Playback, Progress},
        theme::{Colors, Theme},
        track::Track,
    },
};
use gpui::{App, Bounds, Context, DisplayId, Global, Hsla, Pixels, Subscription, Window};
use playback::{LyricsState, PlaybackState, ProgressState};
use playlist::PlaylistState;
use theme::ThemeState;
use track::{RecentState, TrackState};

/// 统一管理初始化、读写和订阅
/// 每种状态使用独立的 GPUI Global
/// 进度更新只唤醒进度条和歌词，不让封面、搜索索引、虚拟列表跟随 timeupdate 重绘
pub struct GlobalState {
    is_dev: bool,
    auto_popups: bool,
    notifications: bool,
    spotlight_shortcut: Option<String>,
    spotlight_bounds: Option<(DisplayId, Bounds<Pixels>)>,
    lyrics_expanded: bool,
}
impl Global for GlobalState {}

macro_rules! observer {
    ($name:ident, $state:ty) => {
        pub fn $name<T: 'static>(
            cx: &mut Context<T>,
            f: impl FnMut(&mut T, &mut Context<T>) + 'static,
        ) -> Subscription {
            cx.observe_global::<$state>(f)
        }
    };
}

impl GlobalState {
    pub fn init(cx: &mut App) {
        cx.set_global(Self {
            is_dev: false,
            // 登录状态只控制首次引导，不影响日常切歌通知和手动打开 Spotlight。
            auto_popups: false,
            notifications: false,
            spotlight_shortcut: None,
            spotlight_bounds: None,
            lyrics_expanded: false,
        });
        cx.set_global(TrackState::default());
        cx.set_global(PlaybackState::default());
        cx.set_global(ProgressState::default());
        cx.set_global(RecentState::default());
        cx.set_global(PlaylistState::default());
        cx.set_global(LyricsState::default());
        cx.set_global(lyric::TimedLyricsState::default());
        cx.set_global(ThemeState::from(Theme {
            main_color: 0xffcfb5,
            palette: Default::default(),
        }));
    }

    observer!(observe_track, TrackState);

    observer!(observe_progress, ProgressState);

    observer!(observe_playback, PlaybackState);

    observer!(observe_recent, RecentState);

    observer!(observe_playlist, PlaylistState);

    observer!(observe_lyrics, LyricsState);

    observer!(observe_theme, ThemeState);

    pub fn observe_track_in<T: 'static>(
        cx: &mut Context<T>,
        window: &Window,
        f: impl FnMut(&mut T, &mut Window, &mut Context<T>) + 'static,
    ) -> Subscription {
        cx.observe_global_in::<TrackState>(window, f)
    }

    pub fn spotlight_shortcut(cx: &App) -> Option<&str> {
        cx.global::<Self>().spotlight_shortcut.as_deref()
    }
    pub fn auto_popups(cx: &App) -> bool {
        cx.global::<Self>().auto_popups
    }
    pub fn is_dev(cx: &App) -> bool {
        cx.global::<Self>().is_dev
    }
    pub fn notifications(cx: &App) -> bool {
        cx.global::<Self>().notifications
    }
    pub fn spotlight_bounds(cx: &App) -> Option<(DisplayId, Bounds<Pixels>)> {
        cx.global::<Self>().spotlight_bounds
    }
    pub fn lyrics_expanded(cx: &App) -> bool {
        cx.global::<Self>().lyrics_expanded
    }
    pub fn set_lyrics_expanded(cx: &mut App, expanded: bool) {
        cx.global_mut::<Self>().lyrics_expanded = expanded;
    }
    pub fn remember_spotlight(cx: &mut App, win: &Window) {
        if let Some(display) = win.display(cx) {
            // 只在辅助进程内保存真实窗口矩形，包含已经展开的歌词高度，再次打开不能重复加高。
            let bounds = crate::libs::panel::restore_bounds(win);
            cx.global_mut::<Self>().spotlight_bounds = Some((display.id(), bounds));
        }
    }
    pub fn colors(cx: &App) -> Colors {
        cx.global::<ThemeState>().0
    }
    pub fn accent(cx: &App) -> Hsla {
        Self::colors(cx).accent
    }
    pub fn track(cx: &App) -> Option<&Track> {
        cx.global::<TrackState>().current.as_ref()
    }
    pub fn is_track_change(cx: &App, id: i64) -> bool {
        cx.global::<TrackState>().is_change(id)
    }
    pub fn id(cx: &App) -> Option<i64> {
        Self::track(cx).map(|t| t.id)
    }
    pub fn playback(cx: &App) -> &Playback {
        &cx.global::<PlaybackState>().0
    }
    pub fn progress(cx: &App) -> &Progress {
        &cx.global::<ProgressState>().0
    }
    pub fn lyrics(cx: &App) -> &[LyricLine] {
        &cx.global::<LyricsState>().0
    }
    pub fn recent(cx: &App) -> &[Track] {
        &cx.global::<RecentState>().0
    }
    pub fn revision(cx: &App) -> &str {
        &cx.global::<PlaylistState>().revision
    }
    pub fn tracks(cx: &App) -> &[Track] {
        &cx.global::<PlaylistState>().tracks
    }
    pub fn search(cx: &App, query: &str) -> Vec<usize> {
        cx.global::<PlaylistState>().search(query)
    }
    pub fn position(cx: &App) -> Option<usize> {
        cx.global::<PlaylistState>().position
    }
    pub fn liked(cx: &App, index: usize) -> Option<bool> {
        cx.global::<PlaylistState>().liked(index)
    }
    pub fn playable(cx: &App, index: usize) -> Option<bool> {
        cx.global::<PlaylistState>().playable(index)
    }

    fn set_track(cx: &mut App, track: Option<Track>) {
        if Self::id(cx) != track.as_ref().map(|t| t.id) {
            cx.set_global(ProgressState::default());
            cx.set_global(LyricsState::default());
            cx.set_global(lyric::TimedLyricsState::default());
            cx.set_global(PlaybackState::default());
        }
        if Self::track(cx) != track.as_ref() {
            cx.global_mut::<TrackState>().set(track);
        }
    }

    pub fn apply(cx: &mut App, data: Data) {
        match data {
            Data::AppMode { is_dev } => cx.global_mut::<Self>().is_dev = is_dev,
            Data::Track(track) => Self::set_track(cx, Some(track)),
            Data::Clear => Self::set_track(cx, None),
            Data::Spotlight { enabled, shortcut } => {
                cx.global_mut::<Self>().spotlight_shortcut = enabled.then_some(shortcut)
            }
            Data::AutoPopups(allowed) => cx.global_mut::<Self>().auto_popups = allowed,
            Data::Notifications(enabled) => cx.global_mut::<Self>().notifications = enabled,
            Data::Theme(theme) => {
                let next = ThemeState::from(theme);
                if Self::colors(cx) != next.0 {
                    cx.set_global(next);
                }
            }
            Data::Playback(state) => {
                if Self::playback(cx) != &state {
                    cx.set_global(PlaybackState(state))
                }
            }
            // 异步切歌时丢弃迟到的上一首进度和歌词。
            Data::Progress(p) => {
                if Self::id(cx) == Some(p.track_id) {
                    cx.set_global(ProgressState(p))
                }
            }
            Data::Lyrics { track_id, lines } => {
                if Self::id(cx) == Some(track_id) {
                    cx.set_global(LyricsState(lines))
                }
            }
            Data::Recent(tracks) => cx.set_global(RecentState(tracks)),
            Data::Queue(queue) => cx.global_mut::<PlaylistState>().replace(queue),
            Data::Availability {
                revision,
                playable,
                liked,
            } => cx
                .global_mut::<PlaylistState>()
                .apply_availability(revision, playable, liked),
            Data::Position(pos) => cx.global_mut::<PlaylistState>().set_position(pos),
        }
    }
}
