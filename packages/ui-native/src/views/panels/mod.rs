mod desktop;
mod ipc;
mod mini;
mod tray;
mod window;

use crate::{
    components::acrylic_background::{AcrylicBackground, ArtChanged},
    libs::{
        WindowCreator, WindowRegistry, WindowRole,
        panel::{self, PanelSurface},
        shortcut::matches,
    },
    model::panel::{PanelAction, PanelKind, PanelSettings},
    state::GlobalState,
};
use gpui::{prelude::*, *};
use std::time::Duration;

pub use ipc::{notify, receive};

enum Body {
    Mini(Box<mini::Mini>),
    Tray(tray::Tray),
    Lyric(desktop::Desktop),
}

pub struct Panel {
    session: u32,
    kind: PanelKind,
    body: Body,
    settings: PanelSettings,
    focus: FocusHandle,
    surface: PanelSurface,
    background: Option<Entity<AcrylicBackground>>,
    bounds: Bounds<Pixels>,
    resize: Option<Point<Pixels>>,
    save: Option<Task<()>>,
}

impl Panel {
    fn new(kind: PanelKind, session: u32, win: &mut Window, cx: &mut Context<Self>) -> Self {
        let focus = cx.focus_handle();
        win.focus(&focus, cx);
        win.set_window_title(match kind {
            PanelKind::Mini => "Aira Mini",
            PanelKind::Tray => "Aira Music",
            PanelKind::Lyric => "Aira 桌面歌词",
        });
        let body = match kind {
            PanelKind::Mini => Body::Mini(Box::new(mini::Mini::new(win, cx))),
            PanelKind::Tray => Body::Tray(tray::Tray::new(cx)),
            PanelKind::Lyric => Body::Lyric(desktop::Desktop::new(session, win, cx)),
        };
        let background =
            (kind != PanelKind::Lyric).then(|| cx.new(|cx| AcrylicBackground::new(win, cx)));
        if let Some(bg) = &background {
            cx.subscribe(bg, |_, _, _: &ArtChanged, cx| cx.notify())
                .detach();
        }
        let mut track = GlobalState::id(cx);
        GlobalState::observe_track(cx, move |this, cx| {
            if track != GlobalState::id(cx) {
                track = GlobalState::id(cx);
                match &mut this.body {
                    Body::Mini(m) => m.changed(),
                    Body::Lyric(d) => d.versions = Default::default(),
                    _ => {}
                }
            }
            cx.notify()
        })
        .detach();
        GlobalState::observe_playback(cx, |_, cx| cx.notify()).detach();
        GlobalState::observe_theme(cx, |_, cx| cx.notify()).detach();
        if kind == PanelKind::Tray {
            cx.observe_window_activation(win, |_, win, _| {
                if !panel::is_active(win) {
                    win.remove_window()
                }
            })
            .detach();
        } else {
            cx.observe_window_bounds(win, |this, win, cx| {
                let bounds = panel::restore_bounds(win);
                if bounds == this.bounds {
                    return;
                }
                this.bounds = bounds;
                if let Some(d) = win.display(cx) {
                    let target = this
                        .kind
                        .constrained(win.viewport_size(), d.visible_bounds().size);
                    if target != win.viewport_size() {
                        win.resize(target);
                    }
                }
                this.save = Some(cx.spawn(async move |weak, cx| {
                    cx.background_executor()
                        .timer(Duration::from_millis(240))
                        .await;
                    let _ = weak.update(cx, |this, cx| {
                        WindowCreator::record_pos(cx, this.kind.role(), this.bounds);
                        this.save = None;
                    });
                }));
                cx.notify();
            })
            .detach();
        }
        let window_id = win.window_handle().window_id();
        cx.on_release(move |this, cx| {
            if this.save.is_some() {
                WindowCreator::record_pos(cx, kind.role(), this.bounds);
            }
            if kind == PanelKind::Lyric
                && WindowRegistry::get_handle_by_role(cx, WindowRole::Radio).is_none()
                && WindowRegistry::get_handle_by_role(cx, kind.role())
                    .is_none_or(|h| h.window_id() == window_id)
            {
                GlobalState::set_timed_lyrics(cx, vec![], String::new());
            }
            notify(kind, session, None, PanelAction::Closed, cx);
        })
        .detach();
        Self {
            kind,
            session,
            focus,
            body,
            settings: Default::default(),
            background,
            surface: if kind == PanelKind::Mini {
                PanelSurface::new(win)
            } else {
                PanelSurface::Tinted
            },
            bounds: panel::restore_bounds(win),
            resize: None,
            save: None,
        }
    }
    fn key(&mut self, e: &KeyDownEvent, win: &mut Window, cx: &mut Context<Self>) {
        if e.keystroke.key == "escape" {
            win.remove_window();
        } else if let Some(i) = self
            .settings
            .bindings
            .iter()
            .position(|b| matches(&e.keystroke, b))
        {
            notify(
                self.kind,
                self.session,
                None,
                PanelAction::Shortcut(i as u32),
                cx,
            );
        } else {
            return;
        }
        cx.stop_propagation();
    }
}

impl Render for Panel {
    fn render(&mut self, win: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let colors = GlobalState::colors(cx);
        let shell = if self.kind == PanelKind::Lyric {
            div().size_full().overflow_hidden()
        } else {
            self.surface.root(colors.surface)
        };
        let mut root = shell
            .relative()
            .track_focus(&self.focus)
            .text_color(colors.text)
            .on_key_down(cx.listener(Self::key));
        if let Some(bg) = &self.background {
            root = root.child(
                bg.clone()
                    .cached(StyleRefinement::default().absolute().inset_0()),
            );
        }
        let session = self.session;
        let art = self.background.as_ref().and_then(|bg| bg.read(cx).cover());
        let content = match &mut self.body {
            Body::Mini(m) => m.layout(session, art, win, cx),
            Body::Tray(t) => t.layout(session, art, win, cx),
            Body::Lyric(d) => d.layout(session, self.resize.is_some(), win, cx),
        };
        root = root.child(content);
        if self.kind != PanelKind::Tray && !matches!(&self.body,Body::Lyric(d) if d.locked) {
            root = root
                .when(self.resize.is_some(), |d| {
                    d.child(Self::resize_listener(cx))
                })
                .on_mouse_up(
                    MouseButton::Left,
                    cx.listener(|this, _, _, cx| this.resize_end(cx)),
                )
                .on_mouse_up_out(
                    MouseButton::Left,
                    cx.listener(|this, _, _, cx| this.resize_end(cx)),
                )
                .child(self.resize_handle(cx))
        }
        if self.kind == PanelKind::Tray {
            div().size_full().p(px(window::TRAY_INSET)).child(root)
        } else {
            root
        }
    }
}

fn artwork(art: Option<std::sync::Arc<RenderImage>>, tray: bool, cx: &App) -> Stateful<Div> {
    use crate::{
        components::{
            feedback::Feedback,
            icon::{Icon, icon},
            player::cover_frame,
            track_links::open,
        },
        ipc::model::NotifyDetailData,
    };
    let mut tile = cover_frame(44.).relative().id("cover");
    if let Some(art) = art {
        tile = tile.child(
            img(art)
                .rounded_md()
                .size_full()
                .object_fit(ObjectFit::Cover),
        );
    } else {
        tile = tile.child(icon(Icon::Music, false).size(px(20.)));
    }
    if let Some(id) = GlobalState::id(cx) {
        tile = tile
            .cursor_pointer()
            .child(Feedback::overlay(black().opacity(0.24), 6.))
            .on_click(move |_, w, cx| {
                open(NotifyDetailData::Cover(id), cx);
                if tray {
                    w.remove_window();
                }
            })
    }
    let playing = GlobalState::playback(cx).playing;
    tile.when(playing || !tray, |d| {
        d.child(
            div()
                .absolute()
                .top(px(if tray { 4. } else { 2. }))
                .right(px(if tray { 4. } else { 2. }))
                .size(px(if tray { 12. } else { 10. }))
                .rounded_full()
                .flex()
                .items_center()
                .justify_center()
                .bg(GlobalState::colors(cx).fill)
                .child(
                    icon(Icon::Disc, false)
                        .size(px(8.))
                        .text_color(GlobalState::colors(cx).ink)
                        .when(playing, |g| {
                            g.with_timed_transformation(TimedTransformation::rotation(
                                Duration::from_millis(2200),
                                Transformation::default(),
                            ))
                        }),
                ),
        )
    })
}
