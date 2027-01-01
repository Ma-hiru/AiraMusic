import { MainWindowManager } from "@/lib/window-manager";
import type { BrowserWindow } from "electron";

type WebPanel = "lyric" | "radio" | "miniplayer";
export type CreateWebPanel = (type: WebPanel) => BrowserWindow;
export type PanelSwitch = {
  opened: boolean;
  replacing?: BrowserWindow;
  cancelRestore?: () => void;
};

// 只迁移已经打开的窗口，等目标窗口确认显示后再释放旧实例。
export function switchWebPanel(
  panel: WebPanel,
  native: boolean,
  create: CreateWebPanel,
  session: undefined | PanelSwitch,
  open: (source: BrowserWindow) => Promise<boolean>,
  close: (restore: boolean) => void
) {
  if (!native) {
    if (!session?.opened) return close(false);
    session.cancelRestore = prepareWebPanel(panel, create, (shown) => {
      session.cancelRestore = undefined;
      // Mini 和 Radio 交接成功时主窗继续隐藏，接替失败才恢复主窗。
      close(!shown);
    });
    return;
  }
  if (session?.cancelRestore) {
    session.cancelRestore();
    session.cancelRestore = undefined;
    return;
  }
  const web = MainWindowManager.get(panel);
  if (!web) return;
  if (!web.isVisible()) return web.destroy();
  void open(web);
}

/**
 * 切换时保留旧面板，直到 Web 窗口真正显示。歌词页挂载后会自行显示，
 * Mini 和 Radio 平时由主界面的按钮显示，这里没有按钮事件，需要在首帧就绪时接手。
 * 若加载期间又切回 GPUI，只取消这次创建，不留下隐藏的 renderer。
 */
function prepareWebPanel(panel: WebPanel, create: CreateWebPanel, done: (shown: boolean) => void) {
  let win: BrowserWindow;
  try {
    win = create(panel);
  } catch {
    done(false);
    return;
  }
  if (win.isVisible()) {
    done(true);
    return;
  }
  const show = () => win.show();
  const timer = setTimeout(fail, 5000);
  function cleanup() {
    clearTimeout(timer);
    win.off("ready-to-show", show);
    win.off("show", ready);
    win.off("closed", fail);
  }
  function ready() {
    cleanup();
    done(true);
  }
  function cancel() {
    cleanup();
    if (!win.isDestroyed()) win.destroy();
  }
  function fail() {
    cancel();
    done(false);
  }
  if (panel !== "lyric") win.once("ready-to-show", show);
  win.once("show", ready);
  win.once("closed", fail);
  return cancel;
}
