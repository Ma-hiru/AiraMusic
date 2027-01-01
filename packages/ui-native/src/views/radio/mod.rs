mod comments;
mod controls;
mod ipc;
mod layout;
mod meta;
mod window;

use crate::{
    components::{
        acrylic_background::{AcrylicBackground, ArtChanged},
        lyric::ClassicLyric,
        wave_progress::WaveProgress,
    },
    libs::{
        WindowCreator, WindowRegistry, WindowRole,
        panel::{self, PanelSurface},
    },
    model::radio::{RadioAction, RadioMeta, RadioSettings},
    state::GlobalState,
};
use comments::Comments;
use gpui::{prelude::*, *};

pub use ipc::{notify, receive};

/// todo 已知 bug，linux 上收起评论不会 resize 窗口
pub struct Radio {
    session: u32,
    focus: FocusHandle,
    surface: PanelSurface,
    bounds: Bounds<Pixels>,
    expanded: bool,
    revision: u32,
    track: Option<i64>,
    settings: RadioSettings,
    meta: RadioMeta,
    likes: String,
    progress: Entity<WaveProgress>,
    remaining: Entity<meta::Remaining>,
    lyrics: Entity<ClassicLyric>,
    comments: Entity<Comments>,
    background: Entity<AcrylicBackground>,
    titles: meta::Titles,
}

impl Radio {
    pub fn new(session: u32, win: &mut Window, cx: &mut Context<Self>) -> Self {
        panel::keep_visible(win);
        #[cfg(target_os = "windows")]
        window::resize(win, cx, true);
        let focus = cx.focus_handle();
        win.focus(&focus, cx);
        win.set_window_title("Aira Radio");
        let comments = cx.new(|cx| Comments::new(session, cx));
        cx.subscribe_in(&comments, win, |this, _, _: &comments::Retry, win, cx| {
            this.panel(true, win, cx)
        })
        .detach();
        let background = cx.new(|cx| AcrylicBackground::new(win, cx));
        cx.subscribe(&background, |_, _, _: &ArtChanged, cx| cx.notify())
            .detach();
        GlobalState::observe_theme(cx, |_, cx| cx.notify()).detach();
        GlobalState::observe_playback(cx, |_, cx| cx.notify()).detach();
        GlobalState::observe_track_in(cx, win, |this, win, cx| {
            if this.track != GlobalState::id(cx) {
                this.track = GlobalState::id(cx);
                win.set_window_title("Aira Radio");
                this.titles = Default::default();
                this.meta = Default::default();
                this.likes.clear();
                this.comments.update(cx, |list, cx| list.reset(cx));
            }
            cx.notify();
        })
        .detach();
        cx.observe_window_bounds(win, |this, win, cx| {
            this.bounds = panel::restore_bounds(win);
            cx.notify();
        })
        .detach();
        let window_id = win.window_handle().window_id();
        cx.on_release(move |this, cx| {
            WindowCreator::record_pos(cx, WindowRole::Radio, this.bounds);
            // 关闭监听与视图释放的顺序不固定。旧窗口释放时不能清空新窗口的歌词。
            if WindowRegistry::get_handle_by_role(cx, WindowRole::DesktopLyric).is_none()
                && WindowRegistry::get_handle_by_role(cx, WindowRole::Radio)
                    .is_none_or(|handle| handle.window_id() == window_id)
            {
                GlobalState::set_timed_lyrics(cx, vec![], String::new());
            }
            notify(this.session, None, RadioAction::Closed, cx);
        })
        .detach();
        Self {
            session,
            focus,
            surface: PanelSurface::new(win),
            bounds: panel::restore_bounds(win),
            expanded: true,
            revision: 0,
            track: GlobalState::id(cx),
            settings: Default::default(),
            meta: Default::default(),
            likes: String::new(),
            background,
            progress: cx.new(|cx| WaveProgress::compact(win, cx)),
            remaining: cx.new(meta::Remaining::new),
            lyrics: cx.new(|cx| {
                ClassicLyric::new(win, cx, move |id, time, cx| {
                    notify(session, Some(id), RadioAction::Jump(time), cx)
                })
            }),
            comments,
            titles: Default::default(),
        }
    }
    fn panel(&mut self, expanded: bool, win: &mut Window, cx: &mut Context<Self>) {
        if self.expanded != expanded {
            self.expanded = expanded;
            window::resize(win, cx, expanded);
        }
        self.revision += 1;
        notify(
            self.session,
            None,
            RadioAction::Panel {
                expanded,
                revision: self.revision,
            },
            cx,
        );
        cx.notify();
    }
}
