/** macOS 菜单栏胶囊配置 */
export interface TrayCapsuleConfig {
  /** 是否显示胶囊 */
  enabled: boolean;
  /** 歌词视口宽度（pt） */
  width: number;
}

type NativeTimedLyrics = {
  tips: string;
  lines: {
    end: number;
    duet: boolean;
    roman: string;
    start: number;
    wait: boolean;
    credits: boolean;
    secondary: boolean;
    translations: string[];
    words: { end: number; note: string; text: string; start: number }[];
  }[];
};
type NativeBindings = { key: string; alt: boolean; ctrl: boolean; meta: boolean; shift: boolean }[];

/** Normal 事件类型以及参数 */
export type NormalEventMaps = {
  event_dock_cover: boolean;
  event_app_restart: boolean;
  event_window_open: WindowType;
  event_native_spotlight: boolean;
  event_native_auto_popups: boolean;
  event_radio_comment_panel: boolean;
  event_native_notifications: boolean;
  event_tray_capsule: TrayCapsuleConfig;
  event_window_browser: { url: string };
  event_window_show: Optional<WindowType>;
  event_miniplayer_focus_window: undefined;
  event_window_close: Optional<WindowType>;
  event_window_debug: Optional<WindowType>;
  event_window_focus: Optional<WindowType>;
  event_window_hidden: Optional<WindowType>;
  event_window_maximize: Optional<WindowType>;
  event_window_minimize: Optional<WindowType>;
  event_window_unmaximize: Optional<WindowType>;
  event_window_unminimize: Optional<WindowType>;
  event_window_check_and_show: Optional<WindowType>;
  event_window_external: { url: string; title: string };
  event_debug_fatal: { error?: string; message: string };
  event_window_title: { title: string; type: WindowType };
  event_dynamic_island_chorus: { trackId: number; points: number[] };
  event_window_penetrate: { penetrate: boolean; type: Optional<WindowType> };
  event_window_traffic_light: { enabled: boolean; type: Optional<WindowType> };
  /** 主窗口合并总开关和各窗口的偏好后，一次性同步实际使用 GPUI 的窗口。 */
  event_native_windows: { mini: boolean; tray: boolean; lyric: boolean; radio: boolean };
  event_debug_log: { message: string; level: "info" | "warn" | "debug" | "error" | "trace" };
  event_dynamic_island: { enabled: boolean; preferBuiltIn: boolean; trackNotification: boolean };
  event_window_move: {
    x?: number;
    y?: number;
    deltaX?: number;
    deltaY?: number;
    type: Optional<WindowType>;
  };
  event_window_resize: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    type: Optional<WindowType>;
  };
  event_window_resize_delta: {
    deltaX?: number;
    deltaY?: number;
    deltaWidth?: number;
    deltaHeight?: number;
    type: Optional<WindowType>;
  };
  event_native_osd: {
    text: string;
    level?: number;
    durationMs?: number;
    icon?: "Info" | "Heart" | "Muted" | "Repeat" | "Volume" | "Shuffle" | "Unheart";
  };
  event_window_pin: {
    pin: boolean;
    type: Optional<WindowType>;
    level?:
      | "dock"
      | "normal"
      | "status"
      | "floating"
      | "main-menu"
      | "modal-panel"
      | "pop-up-menu"
      | "screen-saver"
      | "torn-off-menu";
  };
  event_native_radio_data: {
    session: number;
    trackID?: number;
    data:
      | { Likes: string }
      | {
          Lyrics: NativeTimedLyrics;
        }
      | {
          Settings: {
            speed: number;
            fluid: boolean;
            bindings: NativeBindings;
          };
        }
      | {
          Comments: {
            failed: boolean;
            revision: number;
            items: { author: string; caption: string; content: string }[];
          };
        }
      | {
          Meta: {
            title: string;
            quality: string;
            loading: boolean;
            subtitle: string;
            mode: "fm" | "normal" | "intelligence";
          };
        };
  };
  event_native_panel_data: {
    session: number;
    trackID?: number;
    panel: "mini" | "tray" | "lyric";
    data:
      | { Mini: { fm: boolean; tag: string; queue: boolean; lyrics: boolean; comments: boolean } }
      | {
          Lyrics: NativeTimedLyrics & {
            versions: {
              roman: boolean;
              has_roman: boolean;
              translated: boolean;
              has_translation: boolean;
            };
          };
        }
      | {
          Settings: {
            speed: number;
            wave: boolean;
            fluid: boolean;
            font_size: number;
            color: null | number;
            current_only: boolean;
            bindings: NativeBindings;
            show_locked_info: boolean;
          };
        };
  };
};

/** Normal 事件类型 */
export type NormalEvent = keyof NormalEventMaps;

/** Normal 事件负载类型 */
export type NormalEventArgs<T extends NormalEvent> = NormalEventMaps[T];
