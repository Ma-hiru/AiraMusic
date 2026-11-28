import { Log } from "@/lib/log";
import { MainWindowPreset } from "@/lib/window-preset";
import { MainWindowCreator } from "@/lib/window-creator";
import { MainWindowManager } from "@/lib/window-manager";
import { MainStoreForRenderer } from "@/lib/key-value-store";
import { MainTaskBarCoverPreview } from "@/lib/taskbar-cover";
import type { BrowserWindow } from "electron";

/** 省内存模式：主窗口隐藏后延迟释放的时间 */
const ReleaseDelay = 10_000;
/** 开关在主进程侧的落盘键：主进程读不到渲染层 localStorage，启动瞬间先按上次的值工作 */
const MemorySaveModeKey = "main.memorySaveMode";

/**
 * @desc 主窗口生命周期 \
 * 统一管理主窗口的创建、显示，以及省内存模式下的释放与重建。 \
 * 开启省内存模式后，主窗口隐藏 10s 会被销毁以释放渲染进程内存； \
 * 托盘、Dock、通知、迷你播放器等入口再次显示主窗口时自动重建。
 */
export class MainWindowLifecycle {
  private static memorySaveMode = false;
  private static releaseTimer: Nullable<NodeJS.Timeout> = null;
  /** 应用进入退出流程：放行关闭，不再重建或延迟释放 */
  private static quitting = false;
  /** 主窗口已被省内存模式释放，等待下次显示时重建 */
  private static released = false;
  /** 已绑定监听器的窗口，避免重建过程中的重复绑定 */
  private static readonly bound = new WeakSet<BrowserWindow>();
  /** 重建中、等待 ready-to-show 的窗口，期间不要提前显示 */
  private static readonly preparing = new WeakSet<BrowserWindow>();
  /** 主窗口非预期关闭时的处理，由 MainApp 注入 */
  private static closeHandler: Nullable<NormalFunc> = null;

  /** 是否已被省内存模式释放；window-all-closed 据此继续驻留托盘 */
  static get isReleased() {
    return this.released;
  }

  /** 窗口是否仍在等待就绪（重建后尚未显示） */
  static isPreparing(win: BrowserWindow) {
    return this.preparing.has(win);
  }

  static setCloseHandler(handler: NormalFunc) {
    this.closeHandler = handler;
  }

  /** 启动：恢复开关并创建主窗口，随后注册重建函数 */
  static launch() {
    this.memorySaveMode = MainStoreForRenderer.get(MemorySaveModeKey) === true;
    Log.info("main window", `memory save mode ${this.memorySaveMode ? "enabled" : "disabled"}`);
    const win = this.create(false);
    // 重建函数要在首次创建之后注册，否则 MainWindowCreator 内部的 checkAndShow 会递归重建
    MainWindowManager.registerReviver("main", () => this.create(true));
    return win;
  }

  /** 渲染层同步开关 */
  static setMemorySaveMode(enabled: boolean) {
    const next = Boolean(enabled);
    MainStoreForRenderer.set(MemorySaveModeKey, next);
    if (this.memorySaveMode === next) return;

    this.memorySaveMode = next;
    Log.info("main window", `memory save mode ${next ? "enabled" : "disabled"}`);

    if (!next) return this.cancelRelease();
    const win = MainWindowManager.get("main");
    if (win && !win.isVisible() && !win.isMinimized()) this.scheduleRelease();
  }

  /** 进入退出流程：取消待执行的释放，并放行主窗口关闭 */
  static beginQuit() {
    this.quitting = true;
    this.cancelRelease();
  }

  /**
   * @param show 是否在就绪后显示 \
   * 启动时由渲染层自己显示；省内存模式重建时由主进程兜底显示
   */
  private static create(show: boolean) {
    if (this.quitting) return null;

    const win = MainWindowCreator.create(MainWindowPreset.main);
    if (!win) return null;
    if (this.bound.has(win)) return win;
    this.bound.add(win);

    this.released = false;
    this.bind(win);

    // 任务栏封面与按钮绑定在旧窗口上，重建后需要重新挂载（仅 Windows 原生生效）
    try {
      MainTaskBarCoverPreview.attach();
    } catch (err) {
      Log.warn("main window", "failed to reattach taskbar", err);
    }

    if (show) {
      this.preparing.add(win);
      win.once("ready-to-show", () => {
        this.preparing.delete(win);
        if (win.isDestroyed() || this.quitting) return;
        win.show();
        win.focus();
      });
    }

    return win;
  }

  private static bind(win: BrowserWindow) {
    win.addListener("close", (event) => {
      if (this.quitting) return;
      // 关闭只隐藏：音频由 player 服务继续提供，其他窗口不受影响
      event.preventDefault();
      win.hide();
    });

    win.addListener("hide", () => {
      if (this.quitting) return;
      this.scheduleRelease();
    });

    win.addListener("show", () => {
      this.preparing.delete(win);
      this.cancelRelease();
    });

    win.addListener("closed", () => {
      this.preparing.delete(win);
      this.cancelRelease();
      if (this.quitting) return;
      if (this.released) {
        Log.info("main window", "released by memory save mode");
        return;
      }
      // 非预期关闭：走应用退出流程
      this.quitting = true;
      this.closeHandler?.();
    });
  }

  private static scheduleRelease() {
    if (!this.memorySaveMode || this.quitting || this.released) return;
    this.cancelRelease();
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = null;
      this.release();
    }, ReleaseDelay);
  }

  private static release() {
    if (!this.memorySaveMode || this.quitting) return;
    const win = MainWindowManager.get("main");
    // 只释放真正隐藏的窗口，最小化仍应保留任务栏入口
    if (!win || win.isVisible() || win.isMinimized() || win.isDestroyed()) return;

    this.released = true;
    Log.info("main window", "memory save mode: releasing hidden main window");
    win.destroy();
  }

  private static cancelRelease() {
    if (!this.releaseTimer) return;
    clearTimeout(this.releaseTimer);
    this.releaseTimer = null;
  }
}
