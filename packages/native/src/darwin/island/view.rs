//! 灵动岛原生视图。标题和控件由 AppKit 绘制，活动指示器只驱动 Core Animation 图层。

use std::cell::{Cell, RefCell};

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2::{
    AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send, sel,
};
use objc2_app_kit::{
    NSAccessibility, NSAppearance, NSAppearanceCustomization, NSAppearanceNameDarkAqua,
    NSBezierPath, NSButton, NSButtonType, NSCellImagePosition, NSColor, NSEvent, NSFocusRingType,
    NSFont, NSFontAttributeName, NSFontWeightMedium, NSFontWeightRegular, NSFontWeightSemibold,
    NSForegroundColorAttributeName, NSImage, NSImageScaling, NSImageSymbolConfiguration,
    NSLineBreakMode, NSMenu, NSMenuItem, NSSlider, NSTextAlignment, NSTextField, NSUnderlineStyle,
    NSUnderlineStyleAttributeName, NSView,
};
use objc2_foundation::{
    NSAttributedString, NSDictionary, NSNumber, NSObjectProtocol, NSPoint, NSRect, NSString,
};
use objc2_quartz_core::{CABasicAnimation, CADisplayLink, CALayer, CAMediaTiming, CATransaction};

use super::{
    IslandTrack, Placement, control, current_artists, display_link_tick, interpolate, open_artist,
    rect, seek, set_artist_menu_open, wave::WaveProgress,
};

const OPEN: isize = 1;
const PREVIOUS: isize = 2;
const TOGGLE: isize = 3;
const NEXT: isize = 4;
const ARTIST: isize = 5;
const ALBUM: isize = 6;
const COVER: isize = 7;
const SHUFFLE: isize = 8;
const REPEAT: isize = 9;
const HEART: isize = 10;
const QUEUE: isize = 11;
const COMMENTS: isize = 12;
const BAR_WIDTH: f64 = 28.0;
const BAR_HEIGHT: f64 = 18.0;

#[derive(Default)]
pub(super) struct SurfaceShape {
    path: RefCell<Option<Retained<NSBezierPath>>>,
    expansion: Cell<f64>,
}

define_class!(
    #[unsafe(super = NSView)]
    #[thread_kind = MainThreadOnly]
    #[ivars = SurfaceShape]
    #[name = "AiraDynamicIslandView"]
    pub(super) struct IslandRoot;

    unsafe impl NSObjectProtocol for IslandRoot {}

    impl IslandRoot {
        #[unsafe(method(isFlipped))]
        fn is_flipped(&self) -> bool {
            true
        }

        #[unsafe(method(drawRect:))]
        fn draw(&self, _dirty_rect: NSRect) {
            let shape = self.ivars();
            let path = shape.path.borrow();
            let Some(path) = path.as_deref() else { return };
            NSColor::blackColor().setFill();
            path.fill();
            color(1.0, 1.0, 1.0, interpolate(0.08, 0.14, shape.expansion.get())).setStroke();
            path.setLineWidth(0.75);
            path.stroke();
        }

        #[unsafe(method(islandAnimationTick:))]
        fn animation_tick(&self, _link: &CADisplayLink) {
            display_link_tick();
        }

        #[unsafe(method(islandButtonAction:))]
        fn button_action(&self, sender: &NSButton) {
            let kind = match sender.tag() {
                OPEN => "open",
                PREVIOUS => "previous",
                TOGGLE => "play-toggle",
                NEXT => "next",
                ARTIST => {
                    self.choose_artist(sender);
                    return;
                }
                ALBUM => "album",
                COVER => "cover",
                SHUFFLE => "shuffle-toggle",
                REPEAT => "repeat-cycle",
                HEART => "heart",
                QUEUE => "queue",
                COMMENTS => "comments",
                _ => return,
            };
            control(kind);
        }

        #[unsafe(method(islandSliderAction:))]
        fn slider_action(&self, sender: &NSSlider) {
            seek(sender.doubleValue());
        }

        #[unsafe(method(islandArtistAction:))]
        fn artist_action(&self, item: &NSMenuItem) {
            if let Some(track_id) = item.representedObject().and_then(|id| id.downcast::<NSNumber>().ok()) {
                open_artist(track_id.doubleValue(), item.tag() as f64);
            }
        }
    }
);

struct LinkTitles {
    normal: Retained<NSAttributedString>,
    hovered: Retained<NSAttributedString>,
}

#[derive(Default)]
struct ButtonAppearance {
    hovered: Cell<bool>,
    link_titles: RefCell<Option<LinkTitles>>,
}

define_class!(
    #[unsafe(super = NSButton)]
    #[thread_kind = MainThreadOnly]
    #[ivars = ButtonAppearance]
    #[name = "AiraDynamicIslandButton"]
    struct IslandButton;

    unsafe impl NSObjectProtocol for IslandButton {}

    impl IslandButton {
        #[unsafe(method(acceptsFirstMouse:))]
        fn accepts_first_mouse(&self, _event: Option<&NSEvent>) -> bool {
            // 面板不能成为 key window，仍然将首次点击交给原生按钮。
            true
        }
    }
);

impl IslandButton {
    fn set_hovered(&self, hovered: bool) {
        if self.ivars().hovered.replace(hovered) == hovered || self.refresh_link_title() {
            return;
        }
        if let Some(layer) = self.layer() {
            // 只改外观，保留按钮尺寸、符号选中颜色和 AppKit 自带的按压反馈。
            CATransaction::begin();
            CATransaction::setDisableActions(true);
            match self.tag() {
                COVER => layer.setBorderWidth(if hovered { 1.5 } else { 0.0 }),
                TOGGLE => {
                    let fill = if hovered {
                        color(1.0, 0.76, 0.84, 1.0)
                    } else {
                        accent()
                    };
                    layer.setBackgroundColor(Some(&fill.CGColor()));
                }
                _ => {
                    let fill = hovered.then(|| color(1.0, 1.0, 1.0, 0.16).CGColor());
                    layer.setBackgroundColor(fill.as_deref());
                }
            }
            CATransaction::commit();
        }
    }

    fn refresh_link_title(&self) -> bool {
        let titles = self.ivars().link_titles.borrow();
        let Some(titles) = titles.as_ref() else {
            return false;
        };
        self.setAttributedTitle(if self.ivars().hovered.get() {
            &titles.hovered
        } else {
            &titles.normal
        });
        true
    }
}

impl IslandRoot {
    fn choose_artist(&self, sender: &NSButton) {
        let Some((track_id, artists)) = current_artists() else {
            return;
        };
        if let [artist] = artists.as_slice() {
            open_artist(track_id, artist.id);
            return;
        }
        if artists.is_empty() {
            return;
        }
        let menu = NSMenu::initWithTitle(NSMenu::alloc(self.mtm()), &NSString::from_str("歌手"));
        menu.setAutoenablesItems(false);
        let track = NSNumber::numberWithDouble(track_id);
        for artist in artists {
            let item = unsafe {
                NSMenuItem::initWithTitle_action_keyEquivalent(
                    NSMenuItem::alloc(self.mtm()),
                    &NSString::from_str(&artist.name),
                    Some(sel!(islandArtistAction:)),
                    &NSString::from_str(""),
                )
            };
            unsafe {
                item.setTarget(Some(self));
                item.setRepresentedObject(Some(&track));
            }
            item.setTag(artist.id as isize);
            menu.addItem(&item);
        }
        // AppKit 菜单自行跑跟踪循环，此处未持有 Island 可变借用。选择时再验证原曲目。
        set_artist_menu_open(true);
        menu.popUpMenuPositioningItem_atLocation_inView(None, NSPoint::new(0.0, 0.0), Some(sender));
        set_artist_menu_open(false);
    }
}

pub(super) struct IslandView {
    pub root: Retained<IslandRoot>,
    details: Retained<NSView>,
    cover: Retained<IslandButton>,
    title: Retained<IslandButton>,
    artist: Retained<IslandButton>,
    album: Retained<IslandButton>,
    elapsed: Retained<NSTextField>,
    duration: Retained<NSTextField>,
    progress: WaveProgress,
    previous: Retained<IslandButton>,
    toggle: Retained<IslandButton>,
    next: Retained<IslandButton>,
    secondary: [Retained<IslandButton>; 5],
    playing_icon: Option<Retained<NSImage>>,
    paused_icon: Option<Retained<NSImage>>,
    placeholder: Option<Retained<NSImage>>,
    activity: Retained<NSView>,
    bars: [Retained<CALayer>; 6],
    hovered_button: RefCell<Option<Retained<IslandButton>>>,
    animating: Cell<bool>,
    playing_icon_visible: Cell<bool>,
    displayed_time: Cell<Option<(u64, u64)>>,
}

impl IslandView {
    pub fn new(mtm: MainThreadMarker) -> Self {
        let bounds = rect(0.0, 0.0, 1.0, 1.0);
        let root: Retained<IslandRoot> = unsafe {
            msg_send![super(IslandRoot::alloc(mtm).set_ivars(SurfaceShape::default())), initWithFrame: bounds]
        };
        root.setAppearance(
            NSAppearance::appearanceNamed(unsafe { NSAppearanceNameDarkAqua }).as_deref(),
        );
        root.setWantsLayer(true);
        let details = NSView::initWithFrame(NSView::alloc(mtm), bounds);
        details.setWantsLayer(true);
        if let Some(layer) = details.layer() {
            layer.setMasksToBounds(true);
        }

        let title = link_button(&root, OPEN, "打开正在播放", mtm);
        let artist = link_button(&root, ARTIST, "打开歌手", mtm);
        let album = link_button(&root, ALBUM, "打开专辑", mtm);
        let elapsed = time_label(mtm);
        let duration = time_label(mtm);
        duration.setAlignment(NSTextAlignment::Right);
        let progress = WaveProgress::new(&root, mtm);

        let cover = button(&root, COVER, "查看封面", mtm);
        cover.setImageScaling(NSImageScaling::ScaleProportionallyUpOrDown);
        decorate_button(&cover, Some(&color(0.17, 0.14, 0.19, 1.0)), 6.0);
        if let Some(layer) = cover.layer() {
            layer.setBorderColor(Some(&color(1.0, 1.0, 1.0, 0.68).CGColor()));
        }
        let previous = button(&root, PREVIOUS, "上一首", mtm);
        previous.setImage(symbol("backward.fill", "上一首", 13.0).as_deref());
        let toggle = button(&root, TOGGLE, "播放", mtm);
        toggle.setContentTintColor(Some(&color(0.12, 0.06, 0.10, 1.0)));
        decorate_button(&toggle, Some(&accent()), 17.0);
        let next = button(&root, NEXT, "下一首", mtm);
        next.setImage(symbol("forward.fill", "下一首", 13.0).as_deref());
        let secondary = [
            button(&root, SHUFFLE, "随机播放", mtm),
            button(&root, REPEAT, "循环播放", mtm),
            button(&root, HEART, "红心", mtm),
            button(&root, QUEUE, "播放队列", mtm),
            button(&root, COMMENTS, "歌曲评论", mtm),
        ];
        for icon in [&previous, &next].into_iter().chain(secondary.iter()) {
            decorate_button(icon, None, 9.0);
        }
        configure_tool(&secondary[3], "music.note.list", "播放队列", false);
        configure_tool(&secondary[4], "bubble.left", "歌曲评论", false);

        let activity = NSView::initWithFrame(NSView::alloc(mtm), bounds);
        activity.setWantsLayer(true);
        let bars = std::array::from_fn(|index| {
            let layer = CALayer::layer();
            layer.setFrame(rect(index as f64 * 5.0, (BAR_HEIGHT - 3.0) / 2.0, 3.0, 3.0));
            layer.setCornerRadius(1.5);
            layer.setBackgroundColor(Some(&accent().CGColor()));
            layer.setOpacity(0.55);
            if let Some(parent) = activity.layer() {
                parent.addSublayer(&layer);
            }
            layer
        });

        let detail_views: [&NSView; 9] = [
            &title,
            &artist,
            &album,
            &elapsed,
            &duration,
            &progress.slider,
            &previous,
            &toggle,
            &next,
        ];
        for subview in detail_views {
            details.addSubview(subview);
        }
        for tool in &secondary {
            details.addSubview(tool);
        }
        root.addSubview(&details);
        root.addSubview(&cover);
        root.addSubview(&activity);

        let view = Self {
            root,
            details,
            cover,
            title,
            artist,
            album,
            elapsed,
            duration,
            progress,
            previous,
            toggle,
            next,
            secondary,
            playing_icon: symbol("pause.fill", "暂停", 15.0),
            paused_icon: symbol("play.fill", "播放", 15.0),
            placeholder: symbol("music.note", "专辑封面", 11.0),
            activity,
            bars,
            hovered_button: RefCell::new(None),
            animating: Cell::new(false),
            playing_icon_visible: Cell::new(false),
            displayed_time: Cell::new(None),
        };
        view.set_artwork(None);
        view
    }

    pub fn layout(&self, placement: Placement, phase: f64) {
        let panel = placement.panel_frame();
        let compact = placement.frame(false);
        let expanded = placement.frame(true);
        let body = placement.animated_frame(phase);
        let body = rect(
            body.origin.x - panel.origin.x,
            0.0,
            body.size.width,
            body.size.height,
        );
        let shape = self.root.ivars();
        shape.expansion.set(phase);
        shape.path.replace(Some(island_path(body, phase)));
        self.root.setNeedsDisplay(true);

        // 封面和指示器从原来的位置驶入展开态，整个过程使用同一组原生视图。
        let compact_x = compact.origin.x - panel.origin.x;
        let expanded_x = expanded.origin.x - panel.origin.x;
        let art = (compact.size.height - 10.0).clamp(14.0, 24.0);
        let top = placement.notch_height + 13.0;
        let art_size = interpolate(art, 48.0, phase);
        self.cover.setFrame(rect(
            interpolate(compact_x + 10.0, expanded_x + 16.0, phase),
            interpolate((compact.size.height - art) / 2.0, top, phase),
            art_size,
            art_size,
        ));
        if let Some(layer) = self.cover.layer() {
            // 外层 display link 已经在插值，不让 Core Animation 再单独插值圆角。
            CATransaction::begin();
            CATransaction::setDisableActions(true);
            layer.setCornerRadius(interpolate(5.0, 9.0, phase));
            CATransaction::commit();
        }
        self.activity.setFrame(rect(
            interpolate(
                compact_x + compact.size.width - 39.0,
                expanded_x + expanded.size.width - 44.0,
                phase,
            ),
            interpolate((compact.size.height - BAR_HEIGHT) / 2.0, top + 15.0, phase),
            BAR_WIDTH,
            BAR_HEIGHT,
        ));

        // 标题和控制区稍晚显现。容器随岛身裁切，让控件在长出的区域内部滑入。
        let fade = ((phase - 0.38) / 0.54).clamp(0.0, 1.0);
        let opacity = fade * fade * (3.0 - 2.0 * fade);
        self.details.setHidden(opacity == 0.0);
        if opacity == 0.0 {
            return;
        }
        self.details.setAlphaValue(opacity);
        let width = body.size.width - 32.0;
        let height = body.size.height;
        self.details
            .setFrame(rect(body.origin.x + 16.0, 0.0, width, height));
        let offset = (1.0 - phase) * 16.0;
        // 根视图以顶部为原点；普通 NSView 容器的子控件仍以底部为原点。
        let detail_rect = |x, y, w, h| rect(x, height - (y - offset) - h, w, h);
        self.title
            .setFrame(detail_rect(60.0, top, (width - 95.0).max(0.0), 19.0));
        self.artist
            .setFrame(detail_rect(60.0, top + 19.0, (width - 95.0).max(0.0), 15.0));
        self.album
            .setFrame(detail_rect(60.0, top + 34.0, (width - 95.0).max(0.0), 15.0));
        self.elapsed
            .setFrame(detail_rect(0.0, top + 62.0, 42.0, 16.0));
        self.duration
            .setFrame(detail_rect(width - 42.0, top + 62.0, 42.0, 16.0));
        self.progress
            .slider
            .setFrame(detail_rect(45.0, top + 59.0, (width - 90.0).max(0.0), 20.0));
        let center = width / 2.0;
        let controls_top = top + 87.0;
        self.previous
            .setFrame(detail_rect(center - 67.0, controls_top + 2.0, 34.0, 30.0));
        self.toggle
            .setFrame(detail_rect(center - 17.0, controls_top, 34.0, 34.0));
        self.next
            .setFrame(detail_rect(center + 33.0, controls_top + 2.0, 34.0, 30.0));
        for (index, button) in self.secondary.iter().enumerate() {
            let x = center - 14.0 + (index as f64 - 2.0) * 35.0;
            button.setFrame(detail_rect(x, top + 130.0, 28.0, 26.0));
        }
    }

    pub fn contains_point(&self, point: NSPoint) -> bool {
        self.root
            .ivars()
            .path
            .borrow()
            .as_ref()
            .is_some_and(|path| path.containsPoint(point))
    }

    pub fn set_button_hover(&self, point: Option<NSPoint>) {
        let button = point.and_then(|point| {
            // hitTest 接收父视图坐标。由 AppKit 找真实可点击的视图，复用动画后的几何和裁切。
            // 仅在面板仍持有根视图时查询，AppKit 的父视图在此调用期间有效。
            let parent = unsafe { self.root.superview() };
            let point = self.root.convertPoint_toView(point, parent.as_deref());
            self.root
                .hitTest(point)?
                .downcast::<IslandButton>()
                .ok()
                .filter(|button| button.isEnabled())
        });
        let mut previous = self.hovered_button.borrow_mut();
        if previous.as_ref().map(|button| button.tag())
            == button.as_ref().map(|button| button.tag())
        {
            return;
        }
        if let Some(previous) = previous.take() {
            previous.set_hovered(false);
        }
        if let Some(button) = button.as_ref() {
            button.set_hovered(true);
        }
        *previous = button;
    }

    pub fn set_track(&self, track: &IslandTrack) {
        set_link_text(
            &self.title,
            &track.title,
            15.0,
            unsafe { NSFontWeightSemibold },
            NSColor::whiteColor(),
        );
        let artists = track
            .artists
            .iter()
            .map(|artist| artist.name.as_str())
            .collect::<Vec<_>>()
            .join(" / ");
        set_link_text(
            &self.artist,
            &artists,
            11.0,
            unsafe { NSFontWeightMedium },
            color(0.91, 0.89, 0.93, 1.0),
        );
        self.artist.setEnabled(!track.artists.is_empty());
        set_link_text(
            &self.album,
            track.album.as_deref().unwrap_or(""),
            10.0,
            unsafe { NSFontWeightRegular },
            color(0.76, 0.72, 0.78, 1.0),
        );
        self.album.setEnabled(track.album.is_some());
        self.cover.setEnabled(track.cover_enabled);
        self.previous.setEnabled(track.previous_enabled);
        self.secondary[0].setEnabled(track.shuffle_enabled);
        configure_tool(
            &self.secondary[0],
            "shuffle",
            if track.shuffle {
                "关闭随机播放"
            } else {
                "开启随机播放"
            },
            track.shuffle && track.shuffle_enabled,
        );
        let repeat_symbol = if track.repeat == "one" {
            "repeat.1"
        } else {
            "repeat"
        };
        let repeat_label = match track.repeat.as_str() {
            "one" => "单曲循环",
            "all" => "列表循环",
            _ => "循环关闭",
        };
        configure_tool(
            &self.secondary[1],
            repeat_symbol,
            repeat_label,
            track.repeat != "off",
        );
        self.secondary[2].setEnabled(track.like_enabled);
        configure_tool(
            &self.secondary[2],
            if track.liked { "heart.fill" } else { "heart" },
            if track.liked {
                "取消红心"
            } else {
                "添加红心"
            },
            track.liked,
        );
        if self.playing_icon_visible.replace(track.playing) != track.playing
            || self.toggle.image().is_none()
        {
            let icon = if track.playing {
                &self.playing_icon
            } else {
                &self.paused_icon
            };
            self.toggle.setImage(icon.as_deref());
            let label = NSString::from_str(if track.playing { "暂停" } else { "播放" });
            self.toggle.setAccessibilityLabel(Some(&label));
            self.toggle.setToolTip(Some(&label));
        }
    }

    pub fn set_artwork(&self, image: Option<&NSImage>) {
        self.cover.setImage(image.or(self.placeholder.as_deref()));
    }

    pub fn set_progress(&self, position: f64, duration: f64, buffered: f64) {
        self.progress.set_progress(position, duration, buffered);
        let times = (position as u64, duration as u64);
        if self.displayed_time.replace(Some(times)) != Some(times) {
            self.elapsed
                .setStringValue(&NSString::from_str(&time(times.0)));
            self.duration
                .setStringValue(&NSString::from_str(&time(times.1)));
        }
    }

    pub fn set_chorus(&self, points: Vec<f64>) {
        self.progress.set_chorus(points);
    }

    pub fn set_wave_playing(&self, playing: bool) {
        self.progress.set_playing(playing);
    }

    pub fn wave_needs_frames(&self) -> bool {
        self.progress.needs_frames()
    }

    pub fn redraw_wave(&self) {
        self.progress.redraw();
    }

    pub fn set_animating(&self, playing: bool) {
        if self.animating.replace(playing) == playing {
            return;
        }
        let name = NSString::from_str("aira.playing");
        let key = NSString::from_str("bounds.size.height");
        for (index, bar) in self.bars.iter().enumerate() {
            bar.removeAnimationForKey(&name);
            bar.setOpacity(if playing { 1.0 } else { 0.55 });
            if playing {
                let animation = CABasicAnimation::animationWithKeyPath(Some(&key));
                let target = [7.0, 12.0, 17.0, 10.0, 15.0, 8.0][index];
                unsafe {
                    animation.setFromValue(Some(&NSNumber::numberWithDouble(3.0)));
                    animation.setToValue(Some(&NSNumber::numberWithDouble(target)));
                }
                animation.setDuration([0.44, 0.33, 0.51, 0.39, 0.48, 0.31][index]);
                animation.setAutoreverses(true);
                animation.setRepeatCount(f32::INFINITY);
                // 合成器驱动这六个高度动画，暂停时移除动画，底层的三个像素高圆点自动露出。
                bar.addAnimation_forKey(&animation, Some(&name));
            }
        }
    }
}

fn island_path(body: NSRect, phase: f64) -> Retained<NSBezierPath> {
    let path = NSBezierPath::bezierPath();
    let left = body.origin.x;
    let right = left + body.size.width;
    let bottom = body.size.height;
    let ear = interpolate(5.0, 11.0, phase);
    let radius = interpolate(10.0, 23.0, phase).min(bottom - ear);
    let round = radius * 0.552_285;
    let point = NSPoint::new;
    // 顶边稍微伸出窗口，避免描边在屏幕第一行留出亮缝。肩部向外翻，下沿是圆角。
    path.moveToPoint(point(left - ear, -1.0));
    path.lineToPoint(point(left - ear, 0.0));
    path.curveToPoint_controlPoint1_controlPoint2(
        point(left, ear),
        point(left - ear * 0.25, 0.0),
        point(left, ear * 0.25),
    );
    path.lineToPoint(point(left, bottom - radius));
    path.curveToPoint_controlPoint1_controlPoint2(
        point(left + radius, bottom),
        point(left, bottom - radius + round),
        point(left + radius - round, bottom),
    );
    path.lineToPoint(point(right - radius, bottom));
    path.curveToPoint_controlPoint1_controlPoint2(
        point(right, bottom - radius),
        point(right - radius + round, bottom),
        point(right, bottom - radius + round),
    );
    path.lineToPoint(point(right, ear));
    path.curveToPoint_controlPoint1_controlPoint2(
        point(right + ear, 0.0),
        point(right, ear * 0.25),
        point(right + ear * 0.25, 0.0),
    );
    path.lineToPoint(point(right + ear, -1.0));
    path.closePath();
    path
}

fn label(size: f64, weight: f64, alpha: f64, mtm: MainThreadMarker) -> Retained<NSTextField> {
    let label = NSTextField::labelWithString(&NSString::from_str(""), mtm);
    label.setFont(Some(&NSFont::systemFontOfSize_weight(size, weight)));
    label.setTextColor(Some(&color(1.0, 1.0, 1.0, alpha)));
    label.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
    label
}

fn time_label(mtm: MainThreadMarker) -> Retained<NSTextField> {
    let label = label(10.0, unsafe { NSFontWeightRegular }, 0.55, mtm);
    label.setFont(Some(&NSFont::monospacedDigitSystemFontOfSize_weight(
        10.0,
        unsafe { NSFontWeightMedium },
    )));
    label
}

fn button(
    root: &IslandRoot,
    tag: isize,
    description: &str,
    mtm: MainThreadMarker,
) -> Retained<IslandButton> {
    let bounds = rect(0.0, 0.0, 1.0, 1.0);
    let button: Retained<IslandButton> = unsafe {
        msg_send![super(IslandButton::alloc(mtm).set_ivars(ButtonAppearance::default())), initWithFrame: bounds]
    };
    button.setTitle(&NSString::from_str(""));
    button.setTag(tag);
    button.setButtonType(NSButtonType::MomentaryChange);
    button.setBordered(false);
    button.setImagePosition(NSCellImagePosition::ImageOnly);
    button.setFocusRingType(NSFocusRingType::None);
    button.setContentTintColor(Some(&NSColor::whiteColor()));
    let label = NSString::from_str(description);
    button.setAccessibilityLabel(Some(&label));
    button.setToolTip(Some(&label));
    unsafe {
        button.setTarget(Some(root));
        button.setAction(Some(sel!(islandButtonAction:)));
    }
    button
}

fn link_button(
    root: &IslandRoot,
    tag: isize,
    description: &str,
    mtm: MainThreadMarker,
) -> Retained<IslandButton> {
    let button = button(root, tag, description, mtm);
    button.setImagePosition(NSCellImagePosition::NoImage);
    button.setAlignment(NSTextAlignment::Left);
    button.setLineBreakMode(NSLineBreakMode::ByTruncatingTail);
    button
}

fn set_link_text(
    button: &IslandButton,
    text: &str,
    size: f64,
    weight: f64,
    text_color: Retained<NSColor>,
) {
    let font = NSFont::systemFontOfSize_weight(size, weight);
    let keys = unsafe {
        [
            NSFontAttributeName,
            NSForegroundColorAttributeName,
            NSUnderlineStyleAttributeName,
        ]
    };
    let text = NSString::from_str(text);
    let make_title = |tint: &NSColor, hovered: bool| {
        let underline = NSNumber::numberWithInteger(if hovered {
            NSUnderlineStyle::Single.0
        } else {
            0
        });
        let values: [&AnyObject; 3] = [&font, tint, &underline];
        let attributes = NSDictionary::from_slices(&keys, &values);
        unsafe {
            NSAttributedString::initWithString_attributes(
                NSAttributedString::alloc(),
                &text,
                Some(&attributes),
            )
        }
    };
    button.ivars().link_titles.replace(Some(LinkTitles {
        normal: make_title(&text_color, false),
        hovered: make_title(&accent(), true),
    }));
    button.refresh_link_title();
    button.setToolTip(Some(&text));
}

fn configure_tool(button: &IslandButton, name: &str, description: &str, active: bool) {
    let label = NSString::from_str(description);
    button.setAccessibilityLabel(Some(&label));
    button.setToolTip(Some(&label));
    button.setImage(symbol(name, description, 13.0).as_deref());
    let tint = if active {
        accent()
    } else {
        NSColor::whiteColor()
    };
    button.setContentTintColor(Some(&tint));
}

fn decorate_button(button: &IslandButton, background: Option<&NSColor>, radius: f64) {
    button.setWantsLayer(true);
    if let Some(layer) = button.layer() {
        layer.setCornerRadius(radius);
        layer.setMasksToBounds(true);
        layer.setBackgroundColor(background.map(NSColor::CGColor).as_deref());
    }
}

fn symbol(name: &str, description: &str, size: f64) -> Option<Retained<NSImage>> {
    let image = NSImage::imageWithSystemSymbolName_accessibilityDescription(
        &NSString::from_str(name),
        Some(&NSString::from_str(description)),
    )?;
    image.imageWithSymbolConfiguration(
        &NSImageSymbolConfiguration::configurationWithPointSize_weight(size, unsafe {
            NSFontWeightSemibold
        }),
    )
}

fn time(seconds: u64) -> String {
    format!("{}:{:02}", seconds / 60, seconds % 60)
}

fn color(red: f64, green: f64, blue: f64, alpha: f64) -> Retained<NSColor> {
    NSColor::colorWithSRGBRed_green_blue_alpha(red, green, blue, alpha)
}

fn accent() -> Retained<NSColor> {
    color(1.0, 0.64, 0.74, 1.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn animated_contour_covers_the_top_edge_but_not_the_transparent_bottom_corner() {
        for phase in [0.0, 0.5, 1.0] {
            let path = island_path(
                rect(14.0, 0.0, 112.0 + 200.0 * phase, 32.0 + 118.0 * phase),
                phase,
            );
            assert!(path.containsPoint(NSPoint::new(13.0, 0.0)));
            assert!(path.containsPoint(NSPoint::new(50.0, 10.0)));
            assert!(!path.containsPoint(NSPoint::new(14.5, 31.5 + 118.0 * phase)));
        }
    }
}
