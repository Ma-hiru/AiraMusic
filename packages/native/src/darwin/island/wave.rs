//! AppKit 版波浪进度条。曲线与网页进度条共用 wave-progress，不需要在 NSPanel 内启动 WebView。

use std::cell::{Cell, RefCell};
use std::f64::consts::{PI, TAU};
use std::time::Instant;

use objc2::rc::Retained;
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel};
use objc2_app_kit::{
    NSAccessibility, NSBezierPath, NSColor, NSEvent, NSFocusRingType, NSSlider, NSSliderCell,
    NSView,
};
use objc2_foundation::{NSObjectProtocol, NSPoint, NSRect, NSString};

use super::{begin_scrub, end_scrub, rect, view::IslandRoot};

// 紧凑控件用与现有进度条相同的几何比例。播放相位和收起幅度沿用其 worker 的节拍。
const DENSITY: f64 = 0.7;
const PERIOD: f64 = 3.5;
const AMPLITUDE_TIME: f64 = 0.3;

struct WaveMotion {
    playing: bool,
    at: Instant,
    from: f64,
    paused_phase: f64,
}

impl Default for WaveMotion {
    fn default() -> Self {
        Self {
            playing: false,
            at: Instant::now(),
            from: 0.0,
            paused_phase: 0.0,
        }
    }
}

impl WaveMotion {
    fn sample(&self) -> (f64, f64) {
        let seconds = self.at.elapsed().as_secs_f64();
        let t = (seconds / AMPLITUDE_TIME).min(1.0);
        let eased = 0.5 - (PI * t).cos() / 2.0;
        let target = if self.playing { 1.0 } else { 0.0 };
        let amplitude = self.from + (target - self.from) * eased;
        let phase = if self.playing {
            (seconds / PERIOD * TAU).rem_euclid(TAU)
        } else {
            self.paused_phase
        };
        (phase, amplitude)
    }
}

#[derive(Default)]
pub(super) struct WaveStyle {
    motion: RefCell<WaveMotion>,
    buffered: Cell<f64>,
    chorus: RefCell<Vec<f64>>,
}

define_class!(
    #[unsafe(super = NSSliderCell)]
    #[thread_kind = MainThreadOnly]
    #[name = "AiraDynamicIslandWaveCell"]
    struct WaveCell;

    unsafe impl NSObjectProtocol for WaveCell {}

    impl WaveCell {
        #[unsafe(method(drawBarInside:flipped:))]
        fn draw_bar_inside(&self, bar: NSRect, flipped: bool) {
            if bar.size.width <= 0.0 { return }
            // AppKit 可能复制 NSCell，带析构逻辑的 Rust 状态始终由滑块视图持有。
            let Some(slider) = (unsafe { self.controlView() }).and_then(|view| view.downcast::<IslandSlider>().ok()) else { return };
            let style = slider.ivars();
            let width = bar.size.width;
            let start = bar.origin.x;
            let center = bar.origin.y + bar.size.height / 2.0;
            let height = 6.0 * DENSITY;
            let radius = height / 2.0;
            let progress = start + width * (self.doubleValue() / 100.0).clamp(0.0, 1.0);
            let buffer = width * style.buffered.get();
            let (phase, amplitude) = style.motion.borrow().sample();
            let top = 10.0 - radius;
            let bottom = 10.0 + radius;
            let point = |x, y| NSPoint::new(x, center + if flipped { y - 10.0 } else { 10.0 - y });

            let track = |length: f64, opacity| {
                wave_color(opacity).setFill();
                let round = radius.min(length / 2.0);
                NSBezierPath::bezierPathWithRoundedRect_xRadius_yRadius(
                    rect(start, center - radius, length, height), round, round,
                ).fill();
            };
            track(width, 77.0 / 255.0);
            if start + buffer > progress {
                track(buffer, 0.45);
            }

            if amplitude > 0.01 && progress > start + radius {
                let segments = wave_progress::compute_wave_segments(
                    start, start + radius, progress, top, DENSITY, phase,
                    amplitude * (top / (12.0 * DENSITY)).min(1.0),
                );
                let path = NSBezierPath::bezierPath();
                let round = radius * 0.552_285;
                path.moveToPoint(point(start + radius, bottom));
                path.curveToPoint_controlPoint1_controlPoint2(
                    point(start, 10.0),
                    point(start + radius - round, bottom), point(start, 10.0 + round),
                );
                path.curveToPoint_controlPoint1_controlPoint2(
                    point(start + radius, top),
                    point(start, 10.0 - round), point(start + radius - round, top),
                );
                for segment in segments.as_chunks::<6>().0 {
                    path.curveToPoint_controlPoint1_controlPoint2(
                        point(segment[4] as f64, segment[5] as f64),
                        point(segment[0] as f64, segment[1] as f64),
                        point(segment[2] as f64, segment[3] as f64),
                    );
                }
                path.lineToPoint(point(progress, bottom));
                path.closePath();
                wave_color(1.0).setFill();
                path.fill();
            } else if progress > start {
                track(progress - start, 1.0);
            }

            wave_color(1.0).setFill();
            for percent in style.chorus.borrow().iter().copied() {
                let x = width * percent / 100.0;
                if x < width {
                    NSBezierPath::fillRect(rect(start + x, center - radius, (width - x).min(2.0 * DENSITY), height));
                }
            }
        }

        #[unsafe(method(drawKnob:))]
        fn draw_knob(&self, knob: NSRect) {
            let (x, y) = (knob.origin.x + knob.size.width / 2.0, knob.origin.y + knob.size.height / 2.0);
            let r = 8.0 * DENSITY;
            wave_color(if self.isEnabled() { 1.0 } else { 0.5 }).setFill();
            NSBezierPath::bezierPathWithOvalInRect(rect(x - r, y - r, r * 2.0, r * 2.0)).fill();
        }
    }
);

define_class!(
    #[unsafe(super = NSSlider)]
    #[thread_kind = MainThreadOnly]
    #[ivars = WaveStyle]
    #[name = "AiraDynamicIslandSlider"]
    pub(super) struct IslandSlider;

    unsafe impl NSObjectProtocol for IslandSlider {}

    impl IslandSlider {
        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _event: Option<&NSEvent>) -> bool {
            true
        }

        #[unsafe(method(mouseDown:))]
        fn mouse_down(&self, event: &NSEvent) {
            // 保留 NSSlider 原生拖动和无障碍语义。拖动时外部进度不会覆盖当前位置。
            begin_scrub();
            let _: () = unsafe { msg_send![super(self), mouseDown: event] };
            end_scrub();
        }
    }
);

pub(super) struct WaveProgress {
    pub slider: Retained<IslandSlider>,
}

impl WaveProgress {
    pub fn new(root: &IslandRoot, mtm: MainThreadMarker) -> Self {
        let slider: Retained<IslandSlider> = unsafe {
            msg_send![super(IslandSlider::alloc(mtm).set_ivars(WaveStyle::default())), initWithFrame: rect(0.0, 0.0, 1.0, 1.0)]
        };
        let cell: Retained<WaveCell> =
            unsafe { msg_send![super(WaveCell::alloc(mtm).set_ivars(())), init] };
        slider.setCell(Some(&cell));
        slider.setMinValue(0.0);
        slider.setMaxValue(100.0);
        slider.setVertical(false);
        slider.setContinuous(false);
        slider.setFocusRingType(NSFocusRingType::None);
        slider.setAccessibilityLabel(Some(&NSString::from_str("播放进度")));
        unsafe {
            slider.setTarget(Some(root));
            slider.setAction(Some(sel!(islandSliderAction:)));
        }
        Self { slider }
    }

    pub fn set_progress(&self, position: f64, duration: f64, buffered: f64) {
        let seekable = duration > 0.0;
        if self.slider.isEnabled() != seekable {
            self.slider.setEnabled(seekable);
        }
        self.slider
            .ivars()
            .buffered
            .set(if seekable { buffered / duration } else { 0.0 });
        self.slider.setDoubleValue(if seekable {
            position / duration * 100.0
        } else {
            0.0
        });
    }

    pub fn set_chorus(&self, points: Vec<f64>) {
        self.slider.ivars().chorus.replace(points);
        self.redraw();
    }

    pub fn set_playing(&self, playing: bool) {
        let mut motion = self.slider.ivars().motion.borrow_mut();
        if motion.playing == playing {
            return;
        }
        let (phase, amplitude) = motion.sample();
        *motion = WaveMotion {
            playing,
            at: Instant::now(),
            from: amplitude,
            paused_phase: phase,
        };
        drop(motion);
        self.redraw();
    }

    pub fn needs_frames(&self) -> bool {
        let motion = self.slider.ivars().motion.borrow();
        motion.playing || motion.at.elapsed().as_secs_f64() < AMPLITUDE_TIME && motion.from > 0.0
    }

    pub fn redraw(&self) {
        NSView::setNeedsDisplay(&self.slider, true);
    }
}

fn wave_color(alpha: f64) -> Retained<NSColor> {
    NSColor::colorWithSRGBRed_green_blue_alpha(1.0, 0.70, 0.78, alpha)
}
