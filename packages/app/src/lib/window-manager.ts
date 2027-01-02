import { debounce } from "lodash-es";
import {
  app,
  Tray,
  BrowserWindow,
  type NativeImage,
  type BrowserWindowConstructorOptions
} from "electron";
import { Log } from "@/lib/log";
import { MainIPC } from "@mahiru/ipc/main";
import type { WindowExits } from "@/types/window";
import type { MessageData } from "@mahiru/ipc/types";

export class MainWindowManager {
  private static readonly BrowserWindowList = new Map<WindowType, BrowserWindow>();
  private static readonly AppFrameURLList = new WeakMap<BrowserWindow, string>();
  private static tray: Nullable<Tray> = null;

  /**
   * 创建一个浏览器窗口。
   *
   * @param {BrowserWindowConstructorOptions} [options] - 浏览器窗口配置。
   * @param {WindowType} [id] - 窗口的唯一 ID。
   * @param {WindowExits} [handleExits=HandleExits.IGNORE] - 当窗口已存在时的处理策略。
   *   - `IGNORE`：忽略，直接返回已存在的窗口。
   *   - `CLOSE`：关闭已存在的窗口。
   *   - `DESTROY`：销毁已存在的窗口。
   * @returns {BrowserWindow} 浏览器窗口实例。
   */
  static createBrowserWindow(
    options: Optional<BrowserWindowConstructorOptions>,
    id: WindowType,
    handleExits: WindowExits = "IGNORE"
  ) {
    // 检查是否已存在具有相同 ID 的窗口
    const oldWindow = this.BrowserWindowList.get(id);
    if (oldWindow) {
      // 根据 handleExits 参数处理已存在的窗口
      switch (handleExits) {
        case "DESTROY":
          oldWindow.destroy();
          break;
        case "CLOSE":
          oldWindow.close();
          break;
        case "IGNORE":
          return this.checkAndShow(oldWindow);
      }
    }
    // 创建并存储新的窗口实例
    const window = new BrowserWindow(options || undefined);
    this.BrowserWindowList.set(id, window);
    this.bindWindowBus(window, id);

    window.addListener("close", (e) => {
      if (window.isDestroyed()) {
        this.BrowserWindowList.delete(id);
        e.preventDefault();
      }
    });

    return window;
  }

  static has(id: WindowType) {
    return this.BrowserWindowList.has(id);
  }

  static remove(id: WindowType) {
    return this.BrowserWindowList.delete(id);
  }

  static get(id: WindowType) {
    const win = this.BrowserWindowList.get(id);
    if (!win) return null;
    if (win.isDestroyed() || win.webContents.isDestroyed()) return null;
    return win;
  }

  static getId(window: Optional<BrowserWindow>) {
    if (window) {
      for (const [id, win] of this.BrowserWindowList) {
        if (win === window) return id;
      }
    }
    return null;
  }

  static setAppFrameURL(window: BrowserWindow, url: string) {
    this.AppFrameURLList.set(window, url);
  }

  static getAppFrameURL(window: BrowserWindow) {
    return this.AppFrameURLList.get(window);
  }

  static getAll() {
    return Array.from(this.BrowserWindowList);
  }

  static *[Symbol.iterator](): Generator<[WindowType, BrowserWindow]> {
    for (const w of this.getAll()) {
      yield w;
    }
  }

  /**
   * 仅在用户明确从托盘打开主窗口时激活应用。
   * macOS 菜单栏面板不激活 Electron，原生托盘还可能由另一个进程持有焦点。先切回应用，再指定主窗口，
   * 避免普通窗口恢复、后台通知也打断用户正在操作的其他应用
   */
  static showMainFromTray() {
    const main = this.get("main");
    if (!main) return;
    if (process.platform === "darwin") app.focus({ steal: true });
    return this.checkAndShow(main);
  }

  static checkAndShow<T extends WindowType | BrowserWindow>(
    id: T
  ): T extends WindowType ? Nullable<BrowserWindow> : BrowserWindow {
    const existingWindow = typeof id === "string" ? this.get(id) : (id as BrowserWindow);
    if (existingWindow) {
      if (existingWindow.isMinimized()) {
        existingWindow.restore();
      }
      if (!existingWindow.isVisible()) {
        existingWindow.show();
      }
      existingWindow.focus();
    }
    return existingWindow as T extends WindowType ? Nullable<BrowserWindow> : BrowserWindow;
  }

  static getTray() {
    return this.tray;
  }

  static initTray(image: string | NativeImage) {
    this.tray ||= new Tray(image);
    return this.tray;
  }

  static deliverIPCEvent(
    win: Optional<WindowType | BrowserWindow>,
    action: MessageData<"bus_deliver_window_event">["action"]
  ) {
    if (typeof win === "object") win = this.getId(win);
    if (!win) return;

    Log.debug("windowBus", `${win} - ${action}`);
    try {
      MainIPC.MessageChannel.commitAll({
        type: "bus_deliver_window_event",
        sender: "process",
        data: { type: win, action }
      });
    } catch (err) {
      Log.error("windowBus", "deliver error", `${win} - ${action}`, err);
    }
  }

  private static bindWindowBus(window: BrowserWindow, type?: WindowType) {
    if (!type) return;

    const sendBusMessage = (action: MessageData<"bus_deliver_window_event">["action"]) =>
      this.deliverIPCEvent(type, action);

    window.addListener("closed", () => {
      this.BrowserWindowList.delete(type);
      window.removeAllListeners();
      sendBusMessage("close");
    });
    window.addListener("unmaximize", () => sendBusMessage("unmaximize"));
    window.addListener("maximize", () => sendBusMessage("maximize"));
    window.addListener("minimize", () => sendBusMessage("minimize"));
    window.addListener("restore", () => sendBusMessage("unminimize"));
    window.addListener("hide", () => sendBusMessage("hide"));
    window.addListener("show", () => sendBusMessage("show"));
    window.addListener("blur", () => sendBusMessage("blur"));
    window.addListener("focus", () => sendBusMessage("focus"));
    window.addListener("ready-to-show", () => sendBusMessage("ready"));
    window.addListener("enter-full-screen", () => sendBusMessage("enter-fullscreen"));
    window.addListener("leave-full-screen", () => sendBusMessage("leave-fullscreen"));
    window.addListener("always-on-top-changed", () => sendBusMessage("always-on-top-changed"));
    if (process.platform === "linux") {
      window.addListener(
        "move",
        debounce(() => sendBusMessage("moved"), 500)
      );
      window.addListener(
        "resize",
        debounce(() => sendBusMessage("resized"), 500)
      );
    } else {
      window.addListener("moved", () => sendBusMessage("moved"));
      window.addListener("resized", () => sendBusMessage("resized"));
    }
  }
}
