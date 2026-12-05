//! 灵动岛窗口、屏幕定位与输入。AppKit 对象只在主线程创建、读写和释放。

mod view;
mod wave;

use std::{
    cell::{Cell, RefCell},
    ptr::NonNull,
    time::{Duration, Instant},
};

use block2::RcBlock;
use dispatch::Queue;
use napi::bindgen_prelude::Buffer;
use napi::threadsafe_function::{ThreadsafeFunction, ThreadsafeFunctionCallMode};
use napi::{Error, Result, Status};
use napi_derive::napi;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, ProtocolObject};
use objc2::{AnyThread, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{
    NSApplicationDidChangeScreenParametersNotification, NSBackingStoreType, NSColor, NSEvent,
    NSEventMask, NSImage, NSMainMenuWindowLevel, NSPanel, NSScreen, NSWindowCollectionBehavior,
    NSWindowStyleMask, NSWorkspace, NSWorkspaceActiveSpaceDidChangeNotification,
};
use objc2_foundation::{
    NSData, NSNotification, NSNotificationCenter, NSNotificationName, NSObjectProtocol,
    NSOperationQueue, NSPoint, NSRect, NSRunLoop, NSRunLoopCommonModes, NSSize, NSString,
};
use objc2_quartz_core::CADisplayLink;

use view::IslandView;

// CoreGraphics 的这两个查询使用与 NSScreenNumber 相同的 CGDirectDisplayID。
#[link(name = "CoreGraphics", kind = "framework")]
unsafe extern "C" {
    fn CGDisplayIsBuiltin(display: u32) -> u32;
    fn CGDisplayIsActive(display: u32) -> u32;
}

const HOVER_DELAY: Duration = Duration::from_millis(90);
const LEAVE_DELAY: Duration = Duration::from_millis(200);
const TRACK_NOTICE_DURATION: Duration = Duration::from_millis(1500);
const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);
const COMPACT_WIDTH: f64 = 112.0;
const COMPACT_HEIGHT: f64 = 32.0;
const NOTCH_SIDE_WIDTH: f64 = 39.0;
const PANEL_SIDE_PAD: f64 = 14.0;
/// 支持 CADisplayLink 时按屏幕刷新率更新，旧版 macOS 回退到主队列定时刷新。
const ANIMATION_INTERVAL: Duration = Duration::from_millis(16);

#[napi(object)]
#[derive(Clone)]
pub struct IslandArtist {
    pub id: f64,
    pub name: String,
}

#[napi(object)]
pub struct IslandTrack {
    pub track_id: f64,
    pub title: String,
    pub artists: Vec<IslandArtist>,
    pub album: Option<String>,
    pub playing: bool,
    pub previous_enabled: bool,
    pub cover_enabled: bool,
    pub liked: bool,
    pub like_enabled: bool,
    pub shuffle: bool,
    pub shuffle_enabled: bool,
    pub repeat: String,
}

#[napi(object)]
pub struct IslandAction {
    pub kind: String,
    pub track_id: f64,
    pub percent: Option<f64>,
    pub artist_id: Option<f64>,
}

type IslandActionHandler = ThreadsafeFunction<IslandAction, ()>;

define_class!(
    #[unsafe(super = NSPanel)]
    #[thread_kind = MainThreadOnly]
    #[name = "AiraDynamicIslandPanel"]
    struct IslandPanel;

    unsafe impl NSObjectProtocol for IslandPanel {}

    impl IslandPanel {
        #[unsafe(method(canBecomeKeyWindow))]
        fn can_become_key(&self) -> bool {
            false
        }

        #[unsafe(method(canBecomeMainWindow))]
        fn can_become_main(&self) -> bool {
            false
        }

        #[unsafe(method(constrainFrameRect:toScreen:))]
        fn constrain_frame(&self, frame: NSRect, _screen: Option<&NSScreen>) -> NSRect {
            // AppKit 的默认约束会把窗口从菜单栏移开。窗口的完整位置已用目标屏坐标计算。
            frame
        }
    }
);

impl IslandPanel {
    fn new(mtm: MainThreadMarker) -> Retained<Self> {
        let panel: Retained<Self> = unsafe {
            msg_send![
                super(Self::alloc(mtm).set_ivars(())),
                initWithContentRect: rect(0.0, 0.0, 1.0, 1.0),
                styleMask: NSWindowStyleMask::Borderless | NSWindowStyleMask::NonactivatingPanel,
                backing: NSBackingStoreType::Buffered,
                defer: false
            ]
        };
        unsafe { panel.setReleasedWhenClosed(false) };
        panel.setTitle(&NSString::from_str("AiraMusic 灵动岛"));
        panel.setFloatingPanel(true);
        panel.setHidesOnDeactivate(false);
        panel.setLevel(NSMainMenuWindowLevel + 2);
        panel.setCollectionBehavior(
            NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::FullScreenAuxiliary
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle,
        );
        panel.setOpaque(false);
        panel.setHasShadow(false);
        panel.setBackgroundColor(Some(&NSColor::clearColor()));
        panel.setIgnoresMouseEvents(true);
        panel
    }
}

#[derive(Clone, Copy)]
struct Placement {
    center_x: f64,
    top: f64,
    notch_width: f64,
    notch_height: f64,
    screen_width: f64,
}

impl Placement {
    fn current(mtm: MainThreadMarker, prefer_built_in: bool) -> Option<Self> {
        // screens[0] 是系统主显示器，mainScreen 则跟随焦点。只考虑可用屏幕，合盖不保留内屏目标。
        let screens = NSScreen::screens(mtm);
        let placements = screens.iter().map(|screen| {
            let id = super::display_id(&screen);
            let built_in =
                id != 0 && unsafe { CGDisplayIsBuiltin(id) != 0 && CGDisplayIsActive(id) != 0 };
            Self::from_screen_areas(
                screen.frame(),
                if built_in {
                    screen.safeAreaInsets().top
                } else {
                    0.0
                },
                screen.auxiliaryTopLeftArea(),
                screen.auxiliaryTopRightArea(),
            )
        });
        Self::select(placements, prefer_built_in)
    }

    fn select(mut placements: impl Iterator<Item = Self>, prefer_built_in: bool) -> Option<Self> {
        let primary = placements.next()?;
        if prefer_built_in && primary.notch_width == 0.0 {
            return Some(
                placements
                    .find(|screen| screen.notch_width > 0.0)
                    .unwrap_or(primary),
            );
        }
        Some(primary)
    }

    fn from_screen_areas(frame: NSRect, notch_height: f64, left: NSRect, right: NSRect) -> Self {
        // auxiliaryTop* 与 frame 同为 AppKit 全局屏幕坐标，可直接取内侧边缘。
        let left_edge = left.origin.x + left.size.width;
        let right_edge = right.origin.x;
        let physical_notch = notch_height > 0.0
            && left.size.width > 0.0
            && right.size.width > 0.0
            && right_edge > left_edge;
        let (center_x, top, notch_width, notch_height) = if physical_notch {
            (
                (left_edge + right_edge) / 2.0,
                max_y(frame),
                right_edge - left_edge,
                notch_height,
            )
        } else {
            (
                frame.origin.x + frame.size.width / 2.0,
                max_y(frame),
                0.0,
                0.0,
            )
        };
        Self {
            center_x,
            top,
            notch_width,
            notch_height,
            screen_width: frame.size.width,
        }
    }

    fn frame(self, expanded: bool) -> NSRect {
        let (width, height) = if expanded {
            (
                (self.notch_width + 110.0).max(348.0),
                self.notch_height + 178.0,
            )
        } else if self.notch_width > 0.0 {
            (self.notch_width + NOTCH_SIDE_WIDTH * 2.0, self.notch_height)
        } else {
            (COMPACT_WIDTH, COMPACT_HEIGHT)
        };
        let width = width.min(self.screen_width - PANEL_SIDE_PAD * 2.0);
        rect(
            self.center_x - width / 2.0,
            self.top - height,
            width,
            height,
        )
    }

    fn panel_frame(self) -> NSRect {
        let body = self.frame(true);
        let width = body.size.width + PANEL_SIDE_PAD * 2.0;
        // 窗口在过渡中保持固定尺寸，让岛身、内容与命中区域使用同一个坐标系。
        let height = body.size.height + 2.0;
        rect(
            self.center_x - width / 2.0,
            self.top - height,
            width,
            height,
        )
    }

    fn animated_frame(self, phase: f64) -> NSRect {
        let compact = self.frame(false);
        let expanded = self.frame(true);
        let width = interpolate(compact.size.width, expanded.size.width, phase);
        let height = interpolate(compact.size.height, expanded.size.height, phase);
        rect(
            self.center_x - width / 2.0,
            self.top - height,
            width,
            height,
        )
    }

    fn local_point(self, point: NSPoint) -> NSPoint {
        NSPoint::new(point.x - self.panel_frame().origin.x, self.top - point.y)
    }
}

/// 临界阻尼的展开量及速度，反向悬停时从当前值和速度续跑。
#[derive(Clone, Copy)]
struct Morph {
    from: f64,
    velocity: f64,
    target: f64,
    start: Instant,
}

impl Morph {
    fn sample(self, elapsed: f64) -> (f64, f64, bool) {
        let (frequency, duration) = if self.target == 1.0 {
            (22.0, 0.36)
        } else {
            (26.0, 0.30)
        };
        if elapsed >= duration {
            return (self.target, 0.0, true);
        }
        // x(t) = (A + B·t)e^(-ωt)。B 包含被中断动画的速度，反向时位置和速度都连续。
        let distance = self.from - self.target;
        let b = self.velocity + frequency * distance;
        let decay = (-frequency * elapsed).exp();
        let position = self.target + (distance + b * elapsed) * decay;
        let velocity = (self.velocity - frequency * b * elapsed) * decay;
        (position.clamp(0.0, 1.0), velocity, false)
    }

    fn current(self) -> (f64, f64, bool) {
        self.sample(self.start.elapsed().as_secs_f64())
    }
}

#[derive(Clone, Copy)]
struct PlaybackClock {
    position: f64,
    duration: f64,
    buffered: f64,
    at: Instant,
}

impl PlaybackClock {
    fn new(position: f64, duration: f64, buffered: f64) -> Self {
        let duration = if duration.is_finite() {
            duration.max(0.0)
        } else {
            0.0
        };
        let position = if position.is_finite() {
            position.clamp(0.0, duration)
        } else {
            0.0
        };
        Self {
            position,
            duration,
            buffered: if buffered.is_finite() {
                buffered.clamp(0.0, duration)
            } else {
                0.0
            },
            at: Instant::now(),
        }
    }

    fn elapsed(self, playing: bool) -> f64 {
        let delta = if playing {
            self.at.elapsed().as_secs_f64()
        } else {
            0.0
        };
        (self.position + delta).min(self.duration)
    }
}

struct Observer {
    center: Retained<NSNotificationCenter>,
    token: Retained<ProtocolObject<dyn NSObjectProtocol>>,
}

impl Observer {
    fn new(center: Retained<NSNotificationCenter>, name: &NSNotificationName) -> Self {
        let block = RcBlock::new(|_: NonNull<NSNotification>| {
            // 屏幕通知可能在窗口尺寸变动的调用栈中发出，下一轮主队列再重新定位。
            Queue::main().exec_async(|| {
                if let Some(mtm) = MainThreadMarker::new() {
                    with_island(|island| island.reposition(mtm));
                }
            });
        });
        let token = unsafe {
            center.addObserverForName_object_queue_usingBlock(
                Some(name),
                None,
                Some(&NSOperationQueue::mainQueue()),
                &block,
            )
        };
        Self { center, token }
    }
}

impl Drop for Observer {
    fn drop(&mut self) {
        let token: &ProtocolObject<dyn NSObjectProtocol> = &self.token;
        unsafe { self.center.removeObserver(token.as_ref()) };
    }
}

enum ChorusRequest {
    Idle,
    Pending,
    Loaded,
}

impl ChorusRequest {
    fn reset_pending(&mut self) {
        // 无论网络失败还是回复未到，下一次展开都能重试。成功返回空列表也算已加载。
        if matches!(self, Self::Pending) {
            *self = Self::Idle;
        }
    }
}

struct Island {
    panel: Retained<IslandPanel>,
    view: IslandView,
    on_action: IslandActionHandler,
    placement: Option<Placement>,
    prefer_built_in: bool,
    track_notification_enabled: bool,
    track: Option<IslandTrack>,
    clock: PlaybackClock,
    expanded: bool,
    phase: f64,
    morph: Option<Morph>,
    display_link: Option<Retained<CADisplayLink>>,
    animation_timer: Option<u64>,
    /// 定时任务只持有编号，不持有窗口。关闭、重开或反向移动时，旧任务会自动失效。
    hover_timer: Option<(bool, u64)>,
    track_notice_timer: Option<u64>,
    progress_timer: Option<u64>,
    mouse_monitors: Vec<Retained<AnyObject>>,
    _observers: [Observer; 2],
    /// NSSlider 在自己的事件循环处理拖动。记录起始曲目，避免松手时定位到新歌。
    scrubbing: Option<f64>,
    artist_menu_open: bool,
    chorus_request: ChorusRequest,
}

thread_local! {
    static ISLAND: RefCell<Option<Island>> = const { RefCell::new(None) };
    static TIMER_ID: Cell<u64> = const { Cell::new(0) };
}

fn next_timer_id() -> u64 {
    TIMER_ID.with(|id| {
        let next = id.get().wrapping_add(1);
        id.set(next);
        next
    })
}

fn with_island(mut apply: impl FnMut(&mut Island)) {
    ISLAND.with_borrow_mut(|state| {
        if let Some(island) = state {
            apply(island);
        }
    });
}

impl Island {
    fn new(on_action: IslandActionHandler, mtm: MainThreadMarker) -> Self {
        let panel = IslandPanel::new(mtm);
        let view = IslandView::new(mtm);
        panel.setContentView(Some(&view.root));
        let screen_observer = Observer::new(NSNotificationCenter::defaultCenter(), unsafe {
            NSApplicationDidChangeScreenParametersNotification
        });
        let space_observer = Observer::new(
            NSWorkspace::sharedWorkspace().notificationCenter(),
            unsafe { NSWorkspaceActiveSpaceDidChangeNotification },
        );
        Self {
            panel,
            view,
            on_action,
            placement: None,
            prefer_built_in: true,
            track_notification_enabled: true,
            track: None,
            clock: PlaybackClock::new(0.0, 0.0, 0.0),
            expanded: false,
            phase: 0.0,
            morph: None,
            display_link: None,
            animation_timer: None,
            hover_timer: None,
            track_notice_timer: None,
            progress_timer: None,
            mouse_monitors: Vec::new(),
            _observers: [screen_observer, space_observer],
            scrubbing: None,
            artist_menu_open: false,
            chorus_request: ChorusRequest::Idle,
        }
    }

    fn install_monitors(&mut self) {
        if !self.mouse_monitors.is_empty() {
            return;
        }
        // 收起态整窗透传，不能靠 NSView 的 tracking area 检测进入。两个监听分别覆盖本应用和其他应用。
        let mask = NSEventMask::MouseMoved | NSEventMask::LeftMouseDragged;
        let global = RcBlock::new(|_: NonNull<NSEvent>| on_mouse_move());
        let local = RcBlock::new(|event: NonNull<NSEvent>| {
            on_mouse_move();
            event.as_ptr()
        });
        self.mouse_monitors
            .extend(NSEvent::addGlobalMonitorForEventsMatchingMask_handler(
                mask, &global,
            ));
        self.mouse_monitors
            .extend(unsafe { NSEvent::addLocalMonitorForEventsMatchingMask_handler(mask, &local) });
    }

    fn hide(&mut self) {
        self.expanded = false;
        self.phase = 0.0;
        self.morph = None;
        self.stop_animation_driver();
        self.hover_timer = None;
        self.track_notice_timer = None;
        self.progress_timer = None;
        self.scrubbing = None;
        self.chorus_request.reset_pending();
        self.view.set_button_hover(None);
        self.panel.setIgnoresMouseEvents(true);
        self.panel.orderOut(None);
        self.view.set_wave_playing(false);
        self.view.set_animating(false);
        for monitor in self.mouse_monitors.drain(..) {
            unsafe { NSEvent::removeMonitor(&monitor) };
        }
    }

    fn reposition(&mut self, mtm: MainThreadMarker) {
        self.placement = Placement::current(mtm, self.prefer_built_in);
        if self.track.is_none() || self.placement.is_none() {
            self.hide();
            return;
        }
        if let Some(placement) = self.placement {
            let frame = placement.panel_frame();
            if self.panel.frame() != frame {
                self.panel.setFrame_display(frame, false);
            }
        }
        self.render_island();
        if !self.panel.isVisible() {
            self.panel.orderFrontRegardless();
        }
        self.install_monitors();
        self.view.set_animating(self.playing());
        self.sync_playback_driver();
        self.update_hover();
    }

    fn render_island(&self) {
        if let Some(placement) = self.placement {
            self.view.layout(placement, self.phase);
        }
    }

    fn set_expanded(&mut self, expanded: bool) {
        self.expanded = expanded;
        if !expanded {
            self.chorus_request.reset_pending();
        }
        let target = if expanded { 1.0 } else { 0.0 };
        let (from, velocity) = self.morph.map_or((self.phase, 0.0), |morph| {
            let (position, velocity, _) = morph.current();
            (position, velocity)
        });
        if NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion()
            || (from - target).abs() < f64::EPSILON
        {
            self.phase = target;
            self.morph = None;
        } else {
            self.phase = from;
            self.morph = Some(Morph {
                from,
                velocity,
                target,
                start: Instant::now(),
            });
        }
        self.render_island();
        self.sync_progress();
        self.sync_playback_driver();
        self.request_chorus();
        self.update_mouse_input(NSEvent::mouseLocation());
    }

    fn show_track_notice(&mut self) {
        if !self.track_notification_enabled || self.expanded && self.track_notice_timer.is_none() {
            return;
        }
        // 连续切歌只刷新展开内容和截止时间。用户主动展开的面板没有提示计时器。
        let id = next_timer_id();
        self.track_notice_timer = Some(id);
        self.hover_timer = None;
        if !self.expanded {
            self.set_expanded(true);
        }
        Queue::main().exec_after(TRACK_NOTICE_DURATION, move || {
            with_island(|island| {
                if island.track_notice_timer == Some(id) {
                    island.finish_track_notice();
                }
            });
        });
    }

    fn finish_track_notice(&mut self) {
        if self.track_notice_timer.is_none() {
            return;
        }
        // 到期前确认鼠标位置。即使最后一条移动事件被系统合并，也保留用户正在操作的面板。
        self.update_hover();
        if self.track_notice_timer.take().is_some() {
            self.set_expanded(false);
        }
    }

    fn start_animation_driver(&mut self) {
        if self.display_link.is_some() || self.animation_timer.is_some() {
            return;
        }
        if self
            .panel
            .respondsToSelector(sel!(displayLinkWithTarget:selector:))
        {
            // macOS 14+ 的窗口 display link 会自动跟随窗口所在的屏幕。
            let link = unsafe {
                self.panel
                    .displayLinkWithTarget_selector(&self.view.root, sel!(islandAnimationTick:))
            };
            unsafe { link.addToRunLoop_forMode(&NSRunLoop::mainRunLoop(), NSRunLoopCommonModes) };
            self.display_link = Some(link);
        } else {
            let id = next_timer_id();
            self.animation_timer = Some(id);
            schedule_animation(id);
        }
    }

    fn stop_animation_driver(&mut self) {
        self.animation_timer = None;
        if let Some(link) = self.display_link.take() {
            link.invalidate();
        }
    }

    fn tick_animation(&mut self) {
        if let Some(morph) = self.morph {
            let (phase, _, done) = morph.current();
            self.phase = phase;
            self.render_island();
            self.update_mouse_input(NSEvent::mouseLocation());
            if done {
                self.morph = None;
            }
        }
        if self.expanded {
            self.sync_progress();
            self.view.redraw_wave();
        }
        if !self.needs_display_link() {
            self.stop_animation_driver();
        }
    }

    fn needs_display_link(&self) -> bool {
        self.morph.is_some() || self.expanded && self.view.wave_needs_frames()
    }

    fn sync_playback_driver(&mut self) {
        self.view.set_wave_playing(
            self.expanded
                && self.playing()
                && self.clock.duration > 0.0
                && !NSWorkspace::sharedWorkspace().accessibilityDisplayShouldReduceMotion(),
        );
        // 共用展开过渡的 display link。收起或暂停且波幅归零后不再逐帧刷新。
        if self.needs_display_link() {
            self.start_animation_driver();
        } else {
            self.stop_animation_driver();
        }
        self.sync_progress_timer();
    }

    fn update_mouse_input(&self, location: NSPoint) -> bool {
        // 固定窗口的透明区要继续透传，命中使用当前帧的轮廓，展开初期保留鼠标透传。
        let active_point = self
            .placement
            .filter(|_| self.expanded && self.phase >= 0.85)
            .map(|placement| placement.local_point(location))
            .filter(|&point| self.view.contains_point(point));
        let native_tracking = self.scrubbing.is_some() || self.artist_menu_open;
        let ignores_mouse = active_point.is_none() && !native_tracking;
        if self.panel.ignoresMouseEvents() != ignores_mouse {
            self.panel.setIgnoresMouseEvents(ignores_mouse);
        }
        // 面板和按钮共用同一鼠标位置。拖动或菜单正在跟踪时，不让下方按钮误高亮。
        self.view
            .set_button_hover(if native_tracking { None } else { active_point });
        !ignores_mouse
    }

    fn playing(&self) -> bool {
        self.track.as_ref().is_some_and(|track| track.playing)
    }

    fn set_track(&mut self, track: Option<IslandTrack>, mtm: MainThreadMarker) {
        let old_id = self.track.as_ref().map(|track| track.track_id);
        let playing = self.playing();
        let visible = self.panel.isVisible();
        let Some(track) = track else {
            self.track = None;
            self.clock = PlaybackClock::new(0.0, 0.0, 0.0);
            self.chorus_request = ChorusRequest::Idle;
            self.view.set_chorus(Vec::new());
            self.view.set_artwork(None);
            self.hide();
            return;
        };
        let track_changed = old_id != Some(track.track_id);
        if track_changed {
            self.clock = PlaybackClock::new(0.0, 0.0, 0.0);
            self.chorus_request = ChorusRequest::Idle;
            self.view.set_chorus(Vec::new());
            self.view.set_artwork(None);
        } else if playing != track.playing {
            self.clock = PlaybackClock::new(
                self.clock.elapsed(playing),
                self.clock.duration,
                self.clock.buffered,
            );
        }
        self.view.set_track(&track);
        self.track = Some(track);
        if !visible {
            self.reposition(mtm);
        } else {
            self.view.set_animating(self.playing());
            self.sync_progress();
            self.sync_playback_driver();
            self.request_chorus();
            self.update_mouse_input(NSEvent::mouseLocation());
            if track_changed && old_id.is_some() {
                self.show_track_notice();
            }
        }
    }

    fn request_chorus(&mut self) {
        if let Some(track) = &self.track
            && self.expanded
            && self.track_notice_timer.is_none()
            && matches!(self.chorus_request, ChorusRequest::Idle)
        {
            self.chorus_request = ChorusRequest::Pending;
            self.send_action("request-chorus", track.track_id, None, None);
        }
    }

    fn sync_progress(&self) {
        if self.expanded && self.scrubbing.is_none() {
            self.view.set_progress(
                self.clock.elapsed(self.playing()),
                self.clock.duration,
                self.clock.buffered,
            );
        }
    }

    fn sync_progress_timer(&mut self) {
        if self.expanded && self.playing() && !self.view.wave_needs_frames() {
            if self.progress_timer.is_none() {
                let id = next_timer_id();
                self.progress_timer = Some(id);
                schedule_progress(id);
            }
        } else {
            self.progress_timer = None;
        }
    }

    fn update_hover(&mut self) {
        if !self.panel.isVisible() {
            return;
        }
        let Some(placement) = self.placement else {
            return;
        };
        let location = NSEvent::mouseLocation();
        let interacting = self.update_mouse_input(location);
        if self.track_notice_timer.is_some() {
            if interacting {
                // 只在鼠标碰到已经可点击的岛身时交给普通悬停，提示到期便不会打断操作。
                self.track_notice_timer = None;
                self.request_chorus();
            }
            return;
        }
        // 展开时用最终区域判定移出，鼠标可直接滑向控制区。收起途中则可从仍可见的岛身反向进入。
        let frame = if self.expanded {
            placement.frame(true)
        } else {
            placement.animated_frame(self.phase)
        };
        let margin = if self.expanded { 9.0 } else { 2.0 };
        let hovering =
            contains(frame, location, margin) || self.scrubbing.is_some() || self.artist_menu_open;
        if hovering == self.expanded {
            self.hover_timer = None;
            return;
        }
        if self
            .hover_timer
            .is_some_and(|(target, _)| target == hovering)
        {
            return;
        }
        let id = next_timer_id();
        self.hover_timer = Some((hovering, id));
        let delay = if hovering { HOVER_DELAY } else { LEAVE_DELAY };
        Queue::main().exec_after(delay, move || {
            with_island(|island| {
                if island.hover_timer != Some((hovering, id)) || !island.panel.isVisible() {
                    return;
                }
                // 到点再查一次位置，避免快速移动时系统合并最后一条鼠标事件而误展开。
                island.update_hover();
                if island.hover_timer != Some((hovering, id)) {
                    return;
                }
                island.hover_timer = None;
                island.set_expanded(hovering);
            });
        });
    }

    fn send_action(&self, kind: &str, track_id: f64, percent: Option<f64>, artist_id: Option<f64>) {
        let _ = self.on_action.call(
            Ok(IslandAction {
                kind: kind.into(),
                track_id,
                percent,
                artist_id,
            }),
            ThreadsafeFunctionCallMode::NonBlocking,
        );
    }
}

impl Drop for Island {
    fn drop(&mut self) {
        self.hide();
        self.panel.close();
    }
}

fn schedule_progress(id: u64) {
    Queue::main().exec_after(PROGRESS_INTERVAL, move || {
        with_island(|island| {
            if island.progress_timer == Some(id) {
                island.sync_progress();
                schedule_progress(id);
            }
        });
    });
}

fn schedule_animation(id: u64) {
    Queue::main().exec_after(ANIMATION_INTERVAL, move || {
        with_island(|island| {
            if island.animation_timer == Some(id) {
                island.tick_animation();
                if island.animation_timer == Some(id) {
                    schedule_animation(id);
                }
            }
        });
    });
}

fn display_link_tick() {
    with_island(Island::tick_animation);
}

fn on_mouse_move() {
    ISLAND.with(|state| {
        // AppKit 更改窗口命中行为时可能重入事件监听。外层已处理当前坐标。
        if let Ok(mut state) = state.try_borrow_mut()
            && let Some(island) = state.as_mut()
        {
            island.update_hover();
        }
    });
}

fn control(kind: &str) {
    with_island(|island| {
        if let Some(track) = &island.track {
            island.send_action(kind, track.track_id, None, None);
        }
    });
}

fn current_artists() -> Option<(f64, Vec<IslandArtist>)> {
    ISLAND.with_borrow(|state| {
        let track = state.as_ref()?.track.as_ref()?;
        Some((track.track_id, track.artists.clone()))
    })
}

fn set_artist_menu_open(open: bool) {
    with_island(|island| {
        island.artist_menu_open = open;
        island.update_hover();
    });
}

fn open_artist(track_id: f64, artist_id: f64) {
    with_island(|island| {
        if island.track.as_ref().is_some_and(|track| {
            track.track_id == track_id && track.artists.iter().any(|artist| artist.id == artist_id)
        }) {
            island.send_action("artist", track_id, None, Some(artist_id));
        }
    });
}

fn begin_scrub() {
    with_island(|island| {
        island.hover_timer = None;
        island.scrubbing = island.track.as_ref().map(|track| track.track_id);
    });
}

fn end_scrub() {
    with_island(|island| {
        island.scrubbing = None;
        island.sync_progress();
        island.update_hover();
    });
}

fn seek(percent: f64) {
    with_island(|island| {
        let Some(track_id) = island.track.as_ref().map(|track| track.track_id) else {
            return;
        };
        if island.clock.duration <= 0.0
            || island.scrubbing.is_some_and(|origin| origin != track_id)
            || !percent.is_finite()
        {
            return;
        }
        let percent = percent.clamp(0.0, 100.0);
        island.clock = PlaybackClock::new(
            island.clock.duration * percent / 100.0,
            island.clock.duration,
            island.clock.buffered,
        );
        island.send_action("seek", track_id, Some(percent), None);
    });
}

pub(super) fn rect(x: f64, y: f64, width: f64, height: f64) -> NSRect {
    NSRect::new(NSPoint::new(x, y), NSSize::new(width, height))
}

fn max_y(rect: NSRect) -> f64 {
    rect.origin.y + rect.size.height
}

fn contains(rect: NSRect, position: NSPoint, margin: f64) -> bool {
    position.x >= rect.origin.x - margin
        && position.x <= rect.origin.x + rect.size.width + margin
        && position.y >= rect.origin.y - margin
        && position.y <= max_y(rect) + margin
}

fn interpolate(from: f64, to: f64, phase: f64) -> f64 {
    from + (to - from) * phase
}

fn on_main(apply: impl FnOnce(MainThreadMarker) + Send) {
    if let Some(mtm) = MainThreadMarker::new() {
        apply(mtm);
    } else {
        Queue::main().exec_sync(move || {
            if let Some(mtm) = MainThreadMarker::new() {
                apply(mtm);
            }
        });
    }
}

#[napi(js_name = "createDynamicIsland")]
pub fn create_dynamic_island(on_action: IslandActionHandler) {
    on_main(move |mtm| {
        ISLAND.with(|state| {
            let old = state.replace(Some(Island::new(on_action, mtm)));
            drop(old);
        });
    });
}

#[napi(js_name = "setDynamicIslandTrack")]
pub fn set_dynamic_island_track(track: Option<IslandTrack>) {
    on_main(move |mtm| {
        ISLAND.with_borrow_mut(|state| {
            if let Some(island) = state {
                island.set_track(track, mtm);
            }
        });
    });
}

#[napi(js_name = "setDynamicIslandProgress")]
pub fn set_dynamic_island_progress(track_id: f64, position: f64, duration: f64, buffered: f64) {
    on_main(move |_| {
        with_island(|island| {
            if island
                .track
                .as_ref()
                .is_some_and(|track| track.track_id == track_id)
            {
                island.clock = PlaybackClock::new(position, duration, buffered);
                island.sync_progress();
                island.sync_playback_driver();
            }
        });
    });
}

#[napi(js_name = "setDynamicIslandChorus")]
pub fn set_dynamic_island_chorus(track_id: f64, points: Vec<f64>) {
    on_main(move |_| {
        ISLAND.with_borrow_mut(|state| {
            if let Some(island) = state
                && island
                    .track
                    .as_ref()
                    .is_some_and(|track| track.track_id == track_id)
            {
                let points = points
                    .into_iter()
                    .filter(|p| (0.0..=100.0).contains(p))
                    .take(64)
                    .collect();
                island.chorus_request = ChorusRequest::Loaded;
                island.view.set_chorus(points);
            }
        });
    });
}

#[napi(js_name = "setDynamicIslandPreferBuiltIn")]
pub fn set_dynamic_island_prefer_built_in(prefer_built_in: bool) {
    on_main(move |mtm| {
        with_island(|island| {
            if island.prefer_built_in != prefer_built_in {
                island.prefer_built_in = prefer_built_in;
                island.reposition(mtm);
            }
        });
    });
}

#[napi(js_name = "setDynamicIslandTrackNotification")]
pub fn set_dynamic_island_track_notification(enabled: bool) {
    on_main(move |_| {
        with_island(|island| {
            island.track_notification_enabled = enabled;
            if !enabled {
                island.finish_track_notice();
            }
        });
    });
}

#[napi(js_name = "setDynamicIslandArtwork")]
pub fn set_dynamic_island_artwork(track_id: f64, artwork: Option<Buffer>) -> Result<()> {
    if artwork
        .as_ref()
        .is_some_and(|artwork| artwork.len() > 2 * 1024 * 1024)
    {
        return Err(Error::new(
            Status::InvalidArg,
            "invalid Dynamic Island artwork size",
        ));
    }
    on_main(move |_| {
        with_island(|island| {
            if island
                .track
                .as_ref()
                .is_some_and(|track| track.track_id == track_id)
            {
                let image = artwork.as_ref().and_then(|artwork| {
                    NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(artwork))
                });
                island.view.set_artwork(image.as_deref());
            }
        });
    });
    Ok(())
}

#[napi(js_name = "destroyDynamicIsland")]
pub fn destroy_dynamic_island() {
    on_main(|_| {
        let old = ISLAND.with(|state| state.take());
        drop(old);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chooses_the_builtin_notch_only_when_available_and_preferred() {
        let none = rect(0.0, 0.0, 0.0, 0.0);
        let external =
            Placement::from_screen_areas(rect(1512.0, 0.0, 1920.0, 1080.0), 0.0, none, none);
        let built_in = Placement::from_screen_areas(
            rect(0.0, 0.0, 1512.0, 982.0),
            32.0,
            rect(0.0, 950.0, 671.0, 32.0),
            rect(841.0, 950.0, 671.0, 32.0),
        );
        let no_notch = Placement::from_screen_areas(rect(0.0, 0.0, 1440.0, 900.0), 0.0, none, none);
        let width = |screens: &[Placement], prefer| {
            Placement::select(screens.iter().copied(), prefer)
                .unwrap()
                .frame(false)
                .size
                .width
        };
        assert_eq!(width(&[built_in], true), 248.0);
        assert_eq!(width(&[external], true), 112.0);
        assert_eq!(width(&[external, built_in], true), 248.0);
        assert_eq!(width(&[external, built_in], false), 112.0);
        assert_eq!(width(&[no_notch, external], true), 112.0);
    }

    #[test]
    fn anchors_both_sizes_to_the_physical_notch_on_an_offset_screen() {
        let screen = rect(-1600.0, 130.0, 1600.0, 1000.0);
        let placement = Placement::from_screen_areas(
            screen,
            32.0,
            rect(-1600.0, 1098.0, 716.0, 32.0),
            rect(-714.0, 1098.0, 714.0, 32.0),
        );
        assert_eq!(placement.notch_width, 170.0);
        let compact = placement.frame(false);
        let expanded = placement.frame(true);
        assert_eq!(compact.size.width, 248.0);
        assert_eq!(compact.origin.x + compact.size.width / 2.0, -799.0);
        assert_eq!(expanded.origin.x + expanded.size.width / 2.0, -799.0);
        assert_eq!(max_y(compact), max_y(screen));
        assert_eq!(max_y(expanded), max_y(screen));
    }

    #[test]
    fn keeps_the_compact_external_island_flush_with_the_top_throughout_the_transition() {
        let empty = rect(0.0, 0.0, 0.0, 0.0);
        let placement =
            Placement::from_screen_areas(rect(0.0, 0.0, 1920.0, 1080.0), 0.0, empty, empty);
        assert_eq!(placement.frame(false), rect(904.0, 1048.0, 112.0, 32.0));
        for phase in [0.0, 0.25, 0.5, 0.75, 1.0] {
            let rect = placement.animated_frame(phase);
            assert_eq!(max_y(rect), 1080.0);
            assert_eq!(rect.origin.x + rect.size.width / 2.0, 960.0);
        }
        assert_eq!(max_y(placement.panel_frame()), 1080.0);
    }

    #[test]
    fn keeps_position_and_velocity_when_reversing_mid_animation() {
        let start = Instant::now();
        let expand = Morph {
            from: 0.0,
            velocity: 0.0,
            target: 1.0,
            start,
        };
        let (position, velocity, settled) = expand.sample(0.1);
        assert!(!settled && position > 0.0 && position < 1.0 && velocity > 0.0);
        let collapse = Morph {
            from: position,
            velocity,
            target: 0.0,
            start,
        };
        let (continued_position, continued_velocity, _) = collapse.sample(0.0);
        assert!((continued_position - position).abs() < 1e-12);
        assert!((continued_velocity - velocity).abs() < 1e-12);
        assert_eq!(collapse.sample(0.30), (0.0, 0.0, true));
        assert_eq!(expand.sample(0.36), (1.0, 0.0, true));
    }
}
