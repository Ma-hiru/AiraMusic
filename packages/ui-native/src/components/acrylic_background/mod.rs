mod motion;
mod texture;

use crate::{
    libs::covers::{RADIO_COVER_SIZE, sized_cover_uri},
    state::GlobalState,
};
use gpui::{prelude::*, *};
use std::{
    sync::Arc,
    time::{Duration, Instant},
};
use texture::Texture;

pub struct AcrylicBackground {
    source: Option<SharedUri>,
    current: Option<Texture>,
    previous: Option<Texture>,
    loaded: Instant,
    phase: f32,
    last: Instant,
    speed: f32,
    fluid: bool,
    loading: Option<Task<()>>,
    timer: Option<Task<()>>,
}

pub struct ArtChanged;
impl EventEmitter<ArtChanged> for AcrylicBackground {}

impl AcrylicBackground {
    pub fn new(win: &mut Window, cx: &mut Context<Self>) -> Self {
        let now = Instant::now();
        let mut view = Self {
            source: None,
            current: None,
            previous: None,
            loaded: now,
            phase: 0.,
            last: now,
            speed: 1.,
            fluid: false,
            loading: None,
            timer: None,
        };
        GlobalState::observe_track(cx, |this, cx| this.refresh(cx)).detach();
        GlobalState::observe_playback(cx, |this, cx| {
            this.last = Instant::now();
            cx.notify()
        })
        .detach();
        GlobalState::observe_theme(cx, |_, cx| cx.notify()).detach();
        cx.observe_window_visibility(win, |this, _, _, cx| {
            this.last = Instant::now();
            cx.notify()
        })
        .detach();
        cx.on_release(|this, cx| {
            for texture in [this.previous.take(), this.current.take()]
                .into_iter()
                .flatten()
            {
                texture.release(cx)
            }
        })
        .detach();
        view.refresh(cx);
        view
    }
    pub fn configure(&mut self, fluid: bool, speed: f32, cx: &mut Context<Self>) {
        self.fluid = fluid;
        self.speed = speed.clamp(0.1, 4.);
        self.last = Instant::now();
        cx.notify();
    }
    pub fn cover(&self) -> Option<Arc<RenderImage>> {
        self.current.as_ref().map(|t| t.cover.clone())
    }
    fn refresh(&mut self, cx: &mut Context<Self>) {
        let next = GlobalState::track(cx)
            .and_then(|t| sized_cover_uri(t.id, &t.album.pic_url, RADIO_COVER_SIZE));
        if next == self.source {
            return;
        }
        self.source = next.clone();
        self.loading = None;
        if let Some(t) = self.current.take()
            && let Some(old) = self.previous.replace(t)
        {
            old.release(cx);
        }
        self.loaded = Instant::now();
        cx.emit(ArtChanged);
        cx.notify();
        let Some(uri) = next else {
            return;
        };
        let load = ImageAssetLoader::load(Resource::Uri(uri.clone()), cx);
        self.loading = Some(cx.spawn(async move |weak, cx| {
            // 短时间内连续切歌只触发最后一次读取。Task 随新请求或窗口销毁取消。
            cx.background_executor()
                .timer(Duration::from_millis(90))
                .await;
            let texture = cx
                .background_executor()
                .spawn(async move { Texture::new(load.await.ok()?) })
                .await;
            let _ = weak.update(cx, |this, cx| {
                if this.source.as_ref() != Some(&uri) {
                    return;
                }
                this.loading = None;
                this.current = texture;
                this.loaded = Instant::now();
                cx.emit(ArtChanged);
                cx.notify();
            });
        }));
    }
    fn layers(texture: &Texture, phase: f32, fluid: bool, opacity: f32) -> Div {
        let base = texture.base.clone();
        let blobs = texture.blobs.clone();
        div().absolute().inset_0().opacity(opacity).child(
            canvas(
                |_, _, _| (),
                move |bounds, _, win, _| {
                    // 竖向托盘也要完整覆盖视口，避免只在中间出现一块方形的背景。
                    let width = bounds.size.width.max(bounds.size.height).as_f32();
                    let image = |x: f32, y: f32, d: f32| {
                        let side = px(d * width);
                        Bounds::new(
                            point(
                                bounds.left() + bounds.size.width * x - side * 0.5,
                                bounds.top() + bounds.size.height * y - side * 0.5,
                            ),
                            size(side, side),
                        )
                    };
                    let corners = Corners::all(px(12.));
                    let _ = win.paint_image(bounds, image(0.5, 0.5, 1.1), corners, base, 0, false);
                    if fluid {
                        for (i, blob) in blobs.into_iter().enumerate() {
                            let (x, y, d) = motion::layer(i, phase);
                            let _ =
                                win.paint_image(bounds, image(x, y, d), corners, blob, 0, false);
                        }
                    }
                },
            )
            .size_full(),
        )
    }
}

impl Render for AcrylicBackground {
    fn render(&mut self, win: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let now = Instant::now();
        let colors = GlobalState::colors(cx);
        let animate = win.is_visible() && !cx.reduce_motion();
        let moving =
            animate && self.fluid && GlobalState::playback(cx).playing && self.current.is_some();
        if moving {
            self.phase += now.duration_since(self.last).as_secs_f32().min(0.1) * self.speed;
        }
        self.last = now;
        // 等待新封面期间保持旧底图。加载完成再淡入，避免慢请求中途闪回旧色。
        let waiting = self.loading.is_some();
        let fade = if waiting {
            0.
        } else if animate {
            (now.duration_since(self.loaded).as_secs_f32() / 0.8).min(1.)
        } else {
            1.
        };
        if fade >= 1.
            && let Some(old) = self.previous.take()
        {
            old.release(cx);
        }
        if self.timer.is_none()
            && (moving
                || (!waiting
                    && animate
                    && fade < 1.
                    && (self.current.is_some() || self.previous.is_some())))
        {
            self.timer = Some(cx.spawn(async move |weak, cx| {
                cx.background_executor()
                    .timer(Duration::from_millis(33))
                    .await;
                let _ = weak.update(cx, |this, cx| {
                    this.timer = None;
                    cx.notify();
                });
            }));
        }
        let mut root = div()
            .relative()
            .size_full()
            .rounded(px(12.))
            .bg(colors.surface)
            .overflow_hidden();
        if let Some(texture) = &self.previous {
            root = root.child(Self::layers(
                texture,
                self.phase,
                self.fluid,
                if self.current.is_some() {
                    1.
                } else {
                    1. - fade
                },
            ));
        }
        if let Some(texture) = &self.current {
            root = root.child(Self::layers(
                texture,
                self.phase,
                self.fluid,
                fade * fade * (3. - 2. * fade),
            ));
        }
        root.child(
            div()
                .absolute()
                .inset_0()
                .rounded(px(12.))
                .bg(linear_gradient(
                    225.,
                    linear_color_stop(
                        colors
                            .surface
                            .blend(colors.tertiary.opacity(0.10))
                            .blend(black().opacity(0.40))
                            .opacity(0.54),
                        0.,
                    ),
                    linear_color_stop(
                        colors
                            .surface
                            .blend(colors.accent.opacity(0.10))
                            .blend(black().opacity(0.35))
                            .opacity(0.62),
                        1.,
                    ),
                )),
        )
    }
}
