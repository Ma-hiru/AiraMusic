import type { BrowserWindow } from "electron";

export type CreateWebPanel = (type: "lyric" | "miniplayer") => BrowserWindow;

/**
 * 切换时保留旧面板，直到 Web 窗口真正显示。歌词页挂载后会自行显示，
 * Mini 平时由主界面的按钮显示，这里没有按钮事件，需要在首帧就绪时接手。
 * 若加载期间又切回 GPUI，只取消这次创建，不留下隐藏的 renderer。
 */
export function prepareWebPanel(
  panel: "mini" | "lyric",
  create: CreateWebPanel,
  done: (shown: boolean) => void
) {
  let win: BrowserWindow;
  try {
    win = create(panel === "mini" ? "miniplayer" : "lyric");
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
  if (panel === "mini") win.once("ready-to-show", show);
  win.once("show", ready);
  win.once("closed", fail);
  return cancel;
}
