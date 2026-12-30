use crate::{
    components::{
        lyric::Lyric, player::dispatch, scrollbar::VerticalScrollbar, search::Search,
        smooth_scroll::SmoothScroll, wave_progress::WaveProgress,
    },
    libs::panel::PanelSurface,
    model::player::PlayerCommand,
    state::GlobalState,
};
use gpui::{prelude::*, *};

pub struct Spotlight {
    pub(super) surface: PanelSurface,
    pub(super) input: Entity<Search>,
    pub(super) progress: Entity<WaveProgress>,
    pub(super) queue_view: Entity<super::layout::QueueView>,
    pub(super) lyric: Entity<Lyric>,
    pub(super) expanded: bool,
    pub(super) pinned: bool,
    pub(super) resize_offset: Option<Point<Pixels>>,
    revision: String,
    position: Option<usize>,
    pub(super) query: String,
    pub(super) results: Vec<usize>,
    pub(super) selected: usize,
    pub(super) covers: super::covers::VisibleCovers,
    pub(super) scrollbar: VerticalScrollbar,
    pub(super) scroll: UniformListScrollHandle,
    pub(super) wheel: SmoothScroll,
}
impl Spotlight {
    pub fn new(win: &mut Window, cx: &mut Context<Self>) -> Self {
        super::window::configure(win);
        let input = cx.new(Search::new);
        win.focus(&input.read(cx).focus.clone(), cx);
        cx.observe(&input, |this, input, cx| {
            let query = &input.read(cx).value;
            if &this.query != query {
                this.query = query.clone();
                this.refresh(cx);
            }
        })
        .detach();
        GlobalState::observe_playlist(cx, |this, cx| {
            // 收到可播性或位置增量时保留搜索、滚动和选中项，不再次扫描整张歌单。
            if this.revision != GlobalState::revision(cx) {
                this.refresh(cx);
            } else if this.position != GlobalState::position(cx) && this.query.trim().is_empty() {
                this.position = GlobalState::position(cx);
                this.selected = this.position.unwrap_or_default();
                this.ensure_playable(cx);
                this.reveal();
                cx.notify();
            } else {
                this.ensure_playable(cx);
                cx.notify();
            }
        })
        .detach();
        GlobalState::observe_track(cx, |_, cx| cx.notify()).detach();
        GlobalState::observe_playback(cx, |_, cx| cx.notify()).detach();
        GlobalState::observe_theme(cx, |_, cx| cx.notify()).detach();
        cx.observe_window_bounds(win, |this, win, cx| {
            this.remember_size(win, cx);
        })
        .detach();
        cx.observe_window_activation(win, |this, win, _| {
            if !this.pinned && !crate::libs::panel::is_active(win) {
                win.remove_window();
            }
        })
        .detach();
        let owner = cx.entity();
        let mut view = Self {
            surface: PanelSurface::new(win),
            input,
            progress: cx.new(|cx| WaveProgress::new(win, cx)),
            queue_view: cx.new(|cx| super::layout::QueueView::new(owner, cx)),
            lyric: cx.new(Lyric::new),
            expanded: GlobalState::lyrics_expanded(cx),
            pinned: false,
            resize_offset: None,
            position: None,
            revision: String::new(),
            query: String::new(),
            results: Vec::new(),
            selected: 0,
            covers: Default::default(),
            scrollbar: VerticalScrollbar::default(),
            scroll: UniformListScrollHandle::new(),
            wheel: SmoothScroll::default(),
        };
        view.refresh(cx);
        view
    }
    fn refresh(&mut self, cx: &mut Context<Self>) {
        self.revision = GlobalState::revision(cx).to_owned();
        self.position = GlobalState::position(cx);
        self.covers = Default::default();
        self.results = GlobalState::search(cx, &self.query);
        self.selected = if self.query.trim().is_empty() {
            self.position.unwrap_or(0)
        } else {
            0
        };
        self.ensure_playable(cx);
        self.reveal();
        cx.notify();
    }
    fn reveal(&mut self) {
        self.wheel.reset();
        if !self.results.is_empty() {
            self.scroll
                .scroll_to_item(self.selected, ScrollStrategy::Center);
        }
    }
    fn ensure_playable(&mut self, cx: &App) {
        if let Some(i) = self.results.get(self.selected)
            && GlobalState::playable(cx, *i) == Some(false)
        {
            self.advance(true, cx);
        }
    }
    fn advance(&mut self, down: bool, cx: &App) {
        let count = self.results.len();
        for offset in 1..=count {
            let pos = if down {
                (self.selected + offset) % count
            } else {
                (self.selected + count - offset) % count
            };
            if GlobalState::playable(cx, self.results[pos]) != Some(false) {
                self.selected = pos;
                break;
            }
        }
    }
    pub(super) fn key(&mut self, e: &KeyDownEvent, win: &mut Window, cx: &mut Context<Self>) {
        // 输入法选词时 Enter、方向键和 Esc 都要交给系统，避免误播。
        if self.input.read(cx).marked.is_some() {
            return;
        }
        let count = self.results.len();
        match e.keystroke.key.as_str() {
            "escape" => win.remove_window(),
            "up" | "down" if count > 0 => {
                self.advance(e.keystroke.key == "down", cx);
                self.wheel.reset();
                self.scroll
                    .scroll_to_item(self.selected, ScrollStrategy::Nearest);
                cx.notify();
            }
            "enter" if count > 0 => {
                let index = self.results[self.selected];
                if GlobalState::playable(cx, index) != Some(true) {
                    return;
                }
                let id = GlobalState::tracks(cx)[index].id;
                dispatch(
                    if e.keystroke.modifiers.shift {
                        PlayerCommand::PlayNext(id)
                    } else {
                        PlayerCommand::Play(id)
                    },
                    cx,
                );
                if !self.pinned {
                    win.remove_window();
                }
            }
            _ => return,
        }
        win.prevent_default();
        cx.stop_propagation();
    }
}
