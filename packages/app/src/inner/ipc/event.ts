import { shell, screen, BrowserWindow } from "electron";
import { MainTray } from "@/lib/tray";
import { MainHandle } from "@/lib/handle";
import { Log, runWithLogContext } from "@/lib/log";
import { MainWindowPreset } from "@/lib/window-preset";
import { MainWindowConstants } from "@/constants/window";
import { MainWindowCreator } from "@/lib/window-creator";
import { MainWindowManager } from "@/lib/window-manager";
import { MainScreenResolver } from "@/lib/screen-resolver";
import { MainWindowLifecycle } from "@/lib/window-lifecycle";
import { MainExitCodeConstants } from "@/constants/exit-code";
import type { EventHandlers } from "@mahiru/ipc/types";

export const eventHandlers: EventHandlers = {
  event_app_restart: (e, ok) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (!sender) return;
    ok && MainHandle.get()?.restart(MainExitCodeConstants.NORMAL_EXIT, "manually restart");
  },
  event_tray_capsule: (e, config) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (!sender) return;
    MainTray.applyCapsuleConfig(config);
  },
  event_main_window_memory_mode: (e, enabled) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (!sender) return;
    MainWindowLifecycle.setMemorySaveMode(Boolean(enabled));
  },
  event_window_open: (e, type) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (!sender) return;
    if (type === "agent" && !MainHandle.get()?.agent?.running) {
      Log.warn("event_window_open", "Agent 已关闭，拒绝创建 Agent 窗口");
      return;
    }
    // 主窗口统一交给生命周期处理：省内存模式释放后需要重建并绑定监听器
    if (type === "main") return MainWindowManager.checkAndShow("main");
    return MainWindowCreator.create(MainWindowPreset.get(type));
  },
  event_window_title: (e, { type, title }) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (!sender) return;
    MainWindowManager.get(type)?.setTitle(title || process.env.APP_NAME);
  },
  event_window_focus: (e, type) => {
    if (type === "agent" && !MainHandle.get()?.agent?.running) return;
    if (type === "main") {
      // 省内存模式下主窗口可能已被释放，checkAndShow 会按需重建
      const win = MainWindowManager.get("main");
      if (!win) {
        MainWindowManager.checkAndShow("main");
        return;
      }
      // 重建中的窗口等 ready-to-show 自己显示，避免把空白窗口提前抬到前台
      if (MainWindowLifecycle.isPreparing(win)) return;
      win.focus();
      return;
    }
    const win = type ? MainWindowManager.get(type) : BrowserWindow.fromWebContents(e.sender);
    Log.debug("event_window_focus", type, "win found:", !!win);
    win?.focus();
  },
  event_miniplayer_focus_window: (e) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (!sender || MainWindowManager.getId(sender) !== "miniplayer") return;
    for (const target of ["display", "comments", "image", "main"] as const) {
      if (MainWindowManager.checkAndShow(target)) return;
    }
  },
  event_radio_comment_panel: (e, expanded) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win || MainWindowManager.getId(win) !== "radio") return;
    const current = win.getBounds();
    const size = expanded
      ? MainWindowConstants.WINDOW_BASE_SIZE.radio.base
      : MainWindowConstants.RADIO_COMPACT_SIZE;
    const target = MainScreenResolver.forDisplay(screen.getDisplayMatching(current)).fitBounds({
      x: current.x,
      y: current.y,
      ...size
    });
    resizeWindow(win, target, "absolute", false);
  },
  event_window_external: (e, { url, title }) => {
    if (!MainHandle.isTrustedOrigin(url)) {
      Log.warn("event_window_external", `origin "${url}" is not trusted`);
      return;
    }
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (!sender) return;
    const id = MainWindowManager.getId(sender);
    if (id === "main" || id === "display") {
      return MainWindowCreator.create(MainWindowPreset.external(title, url));
    }
  },
  event_window_browser: (e, { url }) => {
    if (!MainHandle.isTrustedOrigin(url)) {
      Log.warn("event_window_browser", `origin "${url}" is not trusted`);
      return;
    }
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (!sender) return;
    const id = MainWindowManager.getId(sender);
    if (id === "main" || id === "display") {
      shell.openExternal(url).catch((err) => {
        Log.error("event_window_browser", err);
      });
    }
  },
  event_window_debug: (e, type) => {
    const win = type ? MainWindowManager.get(type) : BrowserWindow.fromWebContents(e.sender);
    Log.debug("event_window_debug", type, "win found:", !!win);
    win?.webContents.openDevTools();
  },
  event_window_show: (e, type) => {
    if (type === "agent" && !MainHandle.get()?.agent?.running) return;
    if (type === "main") {
      // 省内存模式下主窗口可能已被释放，checkAndShow 会按需重建
      MainWindowManager.checkAndShow("main");
      return;
    }
    const win = type ? MainWindowManager.get(type) : BrowserWindow.fromWebContents(e.sender);
    Log.debug("event_window_show", type, "win found:", !!win);
    win && !win.isVisible() && win.show();
  },
  event_window_close: (e, type) => {
    const win = type ? MainWindowManager.get(type) : BrowserWindow.fromWebContents(e.sender);
    Log.debug("event_window_close", type, "win found:", !!win);
    if (!win || win.isDestroyed()) return;
    try {
      if (MainWindowManager.getId(win) === "main") {
        // 只关闭当前窗口。迷你播放器、歌词和展示窗口继续连接音频服务。
        win.close();
      } else {
        win.destroy();
      }
    } catch (err) {
      Log.error("event_window_close", type, err);
    }
  },
  event_window_hidden: (e, type) => {
    const win = type ? MainWindowManager.get(type) : BrowserWindow.fromWebContents(e.sender);
    Log.debug("event_window_hidden", type, "win found:", !!win);
    if (type === "tray" && win?.isVisible()) {
      concealTrayWindow(win);
      return;
    }
    win?.isVisible() && win.hide();
  },
  event_window_minimize: (e, type) => {
    const win = type ? MainWindowManager.get(type) : BrowserWindow.fromWebContents(e.sender);
    Log.debug("event_window_minimize", type, "win found:", !!win);
    win && !win.isMinimized() && win.minimize();
  },
  event_window_unminimize: (e, type) => {
    const win = type ? MainWindowManager.get(type) : BrowserWindow.fromWebContents(e.sender);
    Log.debug("event_window_unminimize", type, "win found:", !!win);
    win?.isMinimized() && win.restore();
  },
  event_window_maximize: (e, type) => {
    const win = type ? MainWindowManager.get(type) : BrowserWindow.fromWebContents(e.sender);
    Log.debug("event_window_maximize", type, "win found:", !!win);
    win && !win.isMaximized() && win.maximize();
  },
  event_window_unmaximize: (e, type) => {
    const win = type ? MainWindowManager.get(type) : BrowserWindow.fromWebContents(e.sender);
    Log.debug("event_window_unmaximize", type, "win found:", !!win);
    win?.isMaximized() && win.unmaximize();
  },
  event_window_resize_delta: (e, props) => {
    const { next, current } = resizeWindow(
      props.type ? MainWindowManager.get(props.type) : BrowserWindow.fromWebContents(e.sender),
      { x: props.deltaX, y: props.deltaY, width: props.deltaWidth, height: props.deltaHeight },
      "delta"
    );
    next && Log.debug("event_window_resize_delta", "next:", next, "current:", current);
  },
  event_window_resize: (e, props) => {
    const { next, current } = resizeWindow(
      props.type ? MainWindowManager.get(props.type) : BrowserWindow.fromWebContents(e.sender),
      props,
      "absolute"
    );
    next && Log.debug("event_window_resize", "next:", next, "current:", current);
  },
  event_window_pin: (e, { pin, type, level }) => {
    const win = type ? MainWindowManager.get(type) : BrowserWindow.fromWebContents(e.sender);
    if (process.platform === "linux") {
      win?.setAlwaysOnTop(pin);
    } else {
      win?.setAlwaysOnTop(pin, level);
    }
  },
  event_window_move: (e, props) => {
    const win = props.type
      ? MainWindowManager.get(props.type)
      : BrowserWindow.fromWebContents(e.sender);
    if (!win) return;

    const { x, y, deltaX, deltaY } = props;
    if (x !== undefined && y !== undefined) {
      const next = {
        x: Math.floor(x),
        y: Math.floor(y),
        width: win.getBounds().width,
        height: win.getBounds().height
      };
      const current = win.getBounds();
      if (next.x === current.x && next.y === current.y) return;
      win.setBounds(next);
      Log.debug("event_window_move", "next:", next, "current:", current);
    } else if (deltaX !== undefined && deltaY !== undefined) {
      const current = win.getBounds();
      const next = {
        x: Math.floor(current.x + deltaX),
        y: Math.floor(current.y + deltaY),
        width: current.width,
        height: current.height
      };
      if (next.x === current.x && next.y === current.y) return;
      win.setBounds(next);
      Log.debug("event_window_move", "next:", next, "current:", current);
    }
  },
  event_window_penetrate: (e, props) => {
    const win = props.type
      ? MainWindowManager.get(props.type)
      : BrowserWindow.fromWebContents(e.sender);
    win?.setIgnoreMouseEvents(props.penetrate, { forward: true });
  },
  event_debug_fatal: (e, { error, message }) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (!sender) return;
    Log.error("Fatal Error", "sender:", MainWindowManager.getId(sender), message, error);
    // TODO: MainWindowCreator.create(AppWindows.fatalError(message, error));
    MainWindowPreset.fatalError(message, error);
  },
  event_debug_log: (e, { level, message }) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (!sender) return;
    const name = MainWindowManager.getId(sender);
    if (!Log[level] || !message) return;
    Log[level](`Renderer(${name})`, message);
  }
};

for (const [key, handler] of Object.entries(eventHandlers)) {
  eventHandlers[key as keyof typeof eventHandlers] = ((...args: any[]) => {
    return runWithLogContext({ traceId: `${key}:${crypto.randomUUID()}` }, () => handler(...args));
  }) as never;
}

function resizeWindow(
  win: Optional<BrowserWindow>,
  props: Partial<{ x: number; y: number; width: number; height: number }>,
  mode: "delta" | "absolute",
  animate = true
) {
  if (!win) return {};

  const current = win.getBounds();
  const next =
    mode === "absolute"
      ? {
          x: Math.floor(props.x ?? current.x),
          y: Math.floor(props.y ?? current.y),
          width: Math.floor(props.width ?? current.width),
          height: Math.floor(props.height ?? current.height)
        }
      : {
          x: Math.floor(current.x + (props.x ?? 0)),
          y: Math.floor(current.y + (props.y ?? 0)),
          width: Math.floor(current.width + (props.width ?? 0)),
          height: Math.floor(current.height + (props.height ?? 0))
        };

  if (!Object.values(next).every(Number.isFinite) || next.width <= 0 || next.height <= 0) {
    return {};
  }
  if (
    next.x === current.x &&
    next.y === current.y &&
    next.width === current.width &&
    next.height === current.height
  ) {
    return { current, next };
  }

  const resizable = win.resizable;
  win.setResizable(true);
  try {
    win.setBounds(next, animate);
  } finally {
    win.setResizable(resizable);
  }

  return { current, next };
}

function concealTrayWindow(win: BrowserWindow) {
  win.setIgnoreMouseEvents(true);
  win.setOpacity(0);
  win.setPosition(
    MainWindowConstants.TRAY_HIDDEN_POINT.x,
    MainWindowConstants.TRAY_HIDDEN_POINT.y,
    false
  );
  win.isFocused() && win.blur();
}
