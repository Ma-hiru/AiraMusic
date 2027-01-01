import { MainHandle } from "@/lib/handle";
import { MainWindowManager } from "@/lib/window-manager";
import { MainExitCodeConstants } from "@/constants/exit-code";
import type { BrowserWindow } from "electron";
import type { MessageData, NormalEventMaps } from "@mahiru/ipc/types";
import type { IPCTransportNotifyData, IPCTransportReceiveData } from "@mahiru/ui-native";

import { send } from "./driver";
import { closeRadio } from "./radio";
import { prepareWebPanel, type CreateWebPanel } from "./web-panel";

type Open = Extract<IPCTransportReceiveData, { OpenPanel: unknown }>["OpenPanel"];
type Kind = Open["panel"];
type Message = MessageData<"message_deliver_native_panel">;
type Session = {
  id: number;
  opened: boolean;
  reload: () => void;
  main: BrowserWindow;
  anchor: Open["anchor"];
  ready: Promise<boolean>;
  replacing?: BrowserWindow;
  cancelRestore?: () => void;
  finish: (ok: boolean) => void;
  timer?: ReturnType<typeof setTimeout>;
};

type NativeWindows = NormalEventMaps["event_native_windows"];
let enabled: NativeWindows = { mini: false, lyric: false, tray: false, radio: false };
let serial = 0;
const sessions = new Map<Kind, Session>();
let deliver: undefined | ((data: Message) => void);

export function connectPanels(sink: (data: Message) => void) {
  deliver = sink;
  // 新进程没有窗口和面板数据。保留正在等待的调用，换会话号让 renderer 重发设置和歌词。
  for (const [panel, session] of sessions) {
    if (!session.cancelRestore) requestPanel(panel, session);
  }
}
export function nativeWindowsEnabled(kind: keyof NativeWindows) {
  return enabled[kind];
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
  s.cancelRestore?.();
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
function switchPanel(panel: "mini" | "lyric", native: boolean, create: CreateWebPanel) {
  const session = sessions.get(panel);
  if (!native) {
    if (!session?.opened) return closePanel(panel);
    session.cancelRestore = prepareWebPanel(panel, create, (shown) => {
      session.cancelRestore = undefined;
      // Mini 换成 Web 后主窗仍应隐藏，只有接替失败时才恢复主窗。
      closePanel(panel, !shown);
    });
    return;
  }
  if (session?.cancelRestore) {
    session.cancelRestore();
    session.cancelRestore = undefined;
    return;
  }
  const web = MainWindowManager.get(panel === "mini" ? "miniplayer" : "lyric");
  if (!web) return;
  if (!web.isVisible()) return web.destroy();
  // 只迁移当前可见窗口。保留原实例直到收到 Opened，超时或启动失败仍可继续使用。
  void startPanel(panel, null, web);
}

export function setNativeWindows(next: NativeWindows, create: CreateWebPanel) {
  const previous = enabled;
  enabled = next;
  for (const panel of ["lyric", "mini"] as const) {
    if (previous[panel] !== next[panel]) switchPanel(panel, next[panel], create);
  }
  if (previous.radio && !next.radio) closeRadio();
  if (!previous.radio && next.radio) {
    const radio = MainWindowManager.get("radio");
    if (radio && !radio.isVisible()) radio.destroy();
  }
  if (previous.tray && !next.tray) closePanel("tray");
  if (!previous.tray && next.tray) {
    const tray = MainWindowManager.get("tray");
    if (tray && (!tray.isVisible() || tray.getOpacity() === 0)) tray.destroy();
  }
}

export function openPanel(panel: Kind, anchor: Open["anchor"] = null): Promise<boolean> {
  return startPanel(panel, anchor);
}

function startPanel(
  panel: Kind,
  anchor: Open["anchor"],
  replacing?: BrowserWindow
): Promise<boolean> {
  if (!enabled[panel]) return Promise.resolve(false);
  const current = sessions.get(panel);
  if (current) return current.ready;
  const main = MainWindowManager.get("main");
  const service = MainHandle.get()?.services?.uiNative;
  if (!deliver || !service?.available || !main || main.isDestroyed()) return Promise.resolve(false);
  if (!replacing && panel === "mini" && !main.isVisible()) return Promise.resolve(false);
  if (!replacing && panel === "lyric" && MainWindowManager.get("lyric"))
    return Promise.resolve(false);
  const { promise: ready, resolve: finish } = Promise.withResolvers<boolean>();
  const reload = () => closePanel(panel);
  const session = { id: 0, main, ready, replacing, finish, opened: false, reload, anchor };
  sessions.set(panel, session);
  main.webContents.once("did-start-loading", reload);
  requestPanel(panel, session);
  return ready;
}

function requestPanel(panel: Kind, s: Session) {
  clearTimeout(s.timer);
  const id = (serial = (serial % 0xffffffff) + 1);
  s.id = id;
  const fail = () => {
    if (sessions.get(panel)?.id === id && s.timer) failPanel(panel, s);
  };
  const service = MainHandle.get()?.services?.uiNative;
  s.timer = setTimeout(fail, 2500);
  if (!service) return fail();
  void service.send({ OpenPanel: { panel, session: id, anchor: s.anchor } }).catch(fail);
}

function failPanel(panel: Kind, s: Session) {
  closePanel(panel);
  if (s.opened && panel === "lyric") deliver?.({ type: "action", action: "RestoreLyrics" });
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
  if (action === "Closed" || action === "Failed") {
    if (s.timer && s.opened) return failPanel(panel, s);
    return closePanel(panel, true, false);
  }
  if (action === "Opened") {
    if (!s.timer) return;
    clearTimeout(s.timer);
    s.timer = undefined;
    if (s.main.isDestroyed()) return closePanel(panel, false);
    if (s.opened) return publish();
    if (s.replacing) {
      // 用户可能已关闭来源窗口或回到主界面。迟到的确认不能重新弹窗或销毁新实例。
      const source = s.replacing;
      if (source.isDestroyed() || !source.isVisible() || (panel === "mini" && s.main.isVisible()))
        return closePanel(panel, false);
      s.replacing = undefined;
      source.destroy();
    } else if (panel === "mini" && !s.main.isVisible()) {
      return closePanel(panel, false);
    }
    s.opened = true;
    publish();
    if (panel === "mini") {
      s.main.once("show", mainShown);
      if (s.main.isVisible()) s.main.hide();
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
