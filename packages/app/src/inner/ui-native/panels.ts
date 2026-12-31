import { MainHandle } from "@/lib/handle";
import { MainWindowManager } from "@/lib/window-manager";
import { MainExitCodeConstants } from "@/constants/exit-code";
import type { BrowserWindow } from "electron";
import type { MessageData, NormalEventMaps } from "@mahiru/ipc/types";
import type { IPCTransportNotifyData, IPCTransportReceiveData } from "@mahiru/ui-native";

import { send } from "./driver";
import { closeRadio } from "./radio";

type Open = Extract<IPCTransportReceiveData, { OpenPanel: unknown }>["OpenPanel"];
type Kind = Open["panel"];
type Message = MessageData<"message_deliver_native_panel">;
type Session = {
  id: number;
  opened: boolean;
  reload: () => void;
  main: BrowserWindow;
  ready: Promise<boolean>;
  finish: (ok: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
};

let enabled = false;
let serial = 0;
const sessions = new Map<Kind, Session>();
let deliver: undefined | ((data: Message) => void);

export function connectPanels(sink: (data: Message) => void) {
  deliver = sink;
}
export function nativeWindowsEnabled() {
  return enabled;
}
export function panelVisible(kind: Kind) {
  return !!sessions.get(kind)?.opened;
}
export function panelPending(kind: Kind) {
  return sessions.has(kind);
}
function publish() {
  const id = (kind: Kind) => (panelVisible(kind) ? sessions.get(kind)!.id : 0);
  deliver?.({ type: "state", mini: id("mini"), lyric: id("lyric"), tray: id("tray") });
}
function mainShown() {
  closePanel("mini", false);
}

export function closePanel(panel: Kind, restore = true, requestClose = true) {
  const s = sessions.get(panel);
  if (!s) return;
  sessions.delete(panel);
  clearTimeout(s.timer);
  if (requestClose) send({ ClosePanel: { panel, session: s.id } });
  s.finish(false);
  // 点击关闭后，主窗口的 closed 事件也会触发退出。此时读取 webContents
  // 会直接抛错，但上面的会话、计时器和等待开窗的调用仍需收尾。
  if (s.main.isDestroyed()) return;
  s.main.webContents.off("did-start-loading", s.reload);
  if (panel === "mini") s.main.off("show", mainShown);
  if (!s.opened) return;
  publish();
  if (restore && panel === "mini" && !s.main.isDestroyed()) MainWindowManager.checkAndShow(s.main);
}
export function disconnectPanels(exiting: boolean) {
  const lyrics = panelVisible("lyric");
  for (const panel of sessions.keys()) closePanel(panel, !exiting, false);
  if (!exiting && lyrics) deliver?.({ type: "action", action: "RestoreLyrics" });
  deliver = undefined;
}
export function setNativeWindows(value: boolean) {
  if (enabled === value) return;
  enabled = value;
  if (!value) {
    closeRadio();
    const lyrics = panelVisible("lyric");
    for (const panel of sessions.keys()) closePanel(panel);
    if (lyrics) deliver?.({ type: "action", action: "RestoreLyrics" });
  } else {
    // 先前使用过的网页迷你窗会隐藏驻留，切换后释放其渲染进程。
    const mini = MainWindowManager.get("miniplayer");
    if (mini && !mini.isVisible()) mini.destroy();
    const tray = MainWindowManager.get("tray");
    if (tray && (!tray.isVisible() || tray.getOpacity() === 0)) tray.destroy();
  }
}

export function openPanel(panel: Kind, anchor: Open["anchor"] = null): Promise<boolean> {
  const current = sessions.get(panel);
  if (current) return current.ready;
  const main = MainWindowManager.get("main");
  const service = MainHandle.get()?.services?.uiNative;
  if (!enabled || !deliver || !service?.available || !main || main.isDestroyed())
    return Promise.resolve(false);
  if (panel === "mini" && !main.isVisible()) return Promise.resolve(false);
  if (panel === "lyric" && MainWindowManager.get("lyric")) return Promise.resolve(false);
  const id = (serial = (serial % 0xffffffff) + 1);
  const { promise: ready, resolve: finish } = Promise.withResolvers<boolean>();
  const fail = () => {
    const s = sessions.get(panel);
    if (s?.id === id && !s.opened) closePanel(panel, false);
  };
  const reload = () => closePanel(panel);
  sessions.set(panel, {
    id,
    main,
    ready,
    finish,
    opened: false,
    timer: setTimeout(fail, 2500),
    reload
  });
  main.webContents.once("did-start-loading", reload);
  void service.send({ OpenPanel: { panel, session: id, anchor } }).catch(fail);
  return ready;
}

export function focusAppWindow() {
  for (const target of ["display", "comments", "image", "main"] as const) {
    if (MainWindowManager.checkAndShow(target)) return;
  }
}

export function handlePanel(
  {
    panel,
    action,
    session,
    track_id
  }: Extract<IPCTransportNotifyData, { Panel: unknown }>["Panel"],
  current?: number
) {
  const s = sessions.get(panel);
  if (!s || s.id !== session) return;
  if (action === "Closed" || action === "Failed") return closePanel(panel, true, false);
  if (action === "Opened") {
    if (s.opened) return;
    if (s.main.isDestroyed() || (panel === "mini" && !s.main.isVisible()))
      return closePanel(panel, false);
    clearTimeout(s.timer);
    s.opened = true;
    publish();
    if (panel === "mini") {
      s.main.once("show", mainShown);
      s.main.hide();
    }
    s.finish(true);
    return;
  }
  if (!s.opened) return;
  if (typeof action === "object") {
    if ("Shortcut" in action) return deliver?.({ type: "shortcut", index: action.Shortcut });
    if (panel !== "lyric") return;
    if ("Font" in action) return deliver?.({ type: "font", size: action.Font });
    if ("Color" in action) return deliver?.({ type: "color", value: action.Color });
    if (current && Number(track_id) === current)
      deliver?.({ type: "jump", trackID: current, timeMS: action.Jump });
    return;
  }
  if (panel === "tray") {
    if (action === "ShowMain") return MainWindowManager.checkAndShow("main");
    if (action === "Restart")
      return MainHandle.get()?.restart(MainExitCodeConstants.NORMAL_EXIT, "manually restart");
    if (action === "Quit") return MainHandle.get()?.exit(MainExitCodeConstants.NORMAL_EXIT, "");
  }
  if (panel === "mini") {
    if (action === "Focus") return focusAppWindow();
    if (action === "Queue" || action === "Desktop") return deliver?.({ type: "action", action });
  }
  if (!current || Number(track_id) !== current) return;
  if (action === "Comments" && panel !== "lyric")
    deliver?.({
      type: "track",
      trackID: current,
      action: panel === "mini" ? "ToggleComments" : "Comments"
    });
  if (panel === "lyric" && (action === "Roman" || action === "Translation"))
    deliver?.({ type: "track", trackID: current, action });
}

export function relayPanel({
  data,
  panel,
  session,
  trackID
}: NormalEventMaps["event_native_panel_data"]) {
  const s = sessions.get(panel);
  if (!s?.opened || s.id !== session || !data || typeof data !== "object") return;
  if ("Lyrics" in data && (panel !== "lyric" || !trackID)) return;
  if ("Mini" in data && panel !== "mini") return;
  if (trackID != null && (!Number.isSafeInteger(trackID) || trackID <= 0)) return;
  send({ Panel: { panel, session, track_id: trackID != null ? BigInt(trackID) : null, data } });
}
