import { MainHandle } from "@/lib/handle";
import { MainWindowManager } from "@/lib/window-manager";
import type { BrowserWindow } from "electron";
import type { IPCTransportNotifyData } from "@mahiru/ui-native";
import type { MessageData, NormalEventMaps } from "@mahiru/ipc/types";

import { send } from "./driver";
import { switchWebPanel, type PanelSwitch, type CreateWebPanel } from "./web-panel";

type Session = PanelSwitch & {
  id: number;
  revision: number;
  expanded: boolean;
  main: BrowserWindow;
  ready: Promise<boolean>;
  finish: (ok: boolean) => void;
  timer?: ReturnType<typeof setTimeout>;
};
let active: Session | undefined;
let serial = 0;

type Deliver = (data: MessageData<"message_deliver_native_radio">) => void;
let deliver: Deliver | undefined;

export function connectRadio(sink: Deliver) {
  deliver = sink;
  if (active && !active.cancelRestore) requestRadio(active);
}

export function disconnectRadio(exiting: boolean) {
  closeRadio(!exiting, false);
  deliver = undefined;
}

function publish(session?: Session) {
  deliver?.({
    type: "state",
    session: session?.id ?? 0,
    expanded: !!session?.expanded,
    revision: session?.revision ?? 0
  });
}

function mainShown() {
  closeRadio(false);
}

export function closeRadio(restore = true, requestClose = true) {
  const session = active;
  if (!session) return;
  active = undefined;
  session.cancelRestore?.();
  clearTimeout(session.timer);
  if (requestClose) send({ CloseRadio: session.id });
  session.finish(false);
  if (session.main.isDestroyed()) return;
  session.main.off("show", mainShown);
  session.main.webContents.off("did-start-loading", mainReloaded);
  if (!session.opened) return;
  publish();
  if (restore) MainWindowManager.checkAndShow(session.main);
}
function mainReloaded() {
  closeRadio();
}

export function switchRadio(native: boolean, create: CreateWebPanel) {
  switchWebPanel("radio", native, create, active, openRadio, closeRadio);
}

// 等首个窗口实际创建后再交出主窗口。超时关闭对应请求，避免迟到的窗口盖住回退版。
export function openRadio(replacing?: BrowserWindow): Promise<boolean> {
  if (active) return active.ready;
  const main = MainWindowManager.get("main");
  const service = MainHandle.get()?.services?.uiNative;
  if (!deliver || !main || main.isDestroyed() || !service?.available) return Promise.resolve(false);
  const { promise: ready, resolve: finish } = Promise.withResolvers<boolean>();
  active = { id: 0, main, ready, finish, replacing, opened: false, expanded: true, revision: 0 };
  main.webContents.once("did-start-loading", mainReloaded);
  requestRadio(active);
  return ready;
}

function requestRadio(s: Session) {
  clearTimeout(s.timer);
  const id = (serial = (serial % 0xffffffff) + 1);
  s.id = id;
  s.revision = 0;
  s.expanded = true;
  const fail = () => {
    if (active?.id === id && active.timer) closeRadio();
  };
  const service = MainHandle.get()?.services?.uiNative;
  s.timer = setTimeout(fail, 2500);
  if (!service) return fail();
  void service.send({ OpenRadio: id }).catch(fail);
}

export function handleRadio(
  { action, session, track_id }: Extract<IPCTransportNotifyData, { Radio: unknown }>["Radio"],
  current?: number
) {
  const s = active;
  if (!s || s.id !== session) return;
  if (action === "Closed" || action === "Failed") return closeRadio(true, false);
  if (action === "Opened") {
    if (!s.timer) return;
    clearTimeout(s.timer);
    s.timer = undefined;
    if (s.main.isDestroyed()) return closeRadio(false);
    if (s.opened) return publish(s);
    if (s.replacing) {
      // 切换期间用户可能已返回主窗，迟到的回执不能重新接管。
      const source = s.replacing;
      if (source.isDestroyed() || !source.isVisible() || s.main.isVisible())
        return closeRadio(false);
      s.replacing = undefined;
      source.destroy();
    } else if (!s.main.isVisible()) return closeRadio(false);
    s.opened = true;
    s.main.once("show", mainShown);
    publish(s);
    if (s.main.isVisible()) s.main.hide();
    s.finish(true);
    return;
  }
  if (!s.opened) return;
  if (typeof action === "object") {
    if ("Panel" in action) {
      if (action.Panel.revision <= s.revision) return;
      s.expanded = action.Panel.expanded;
      s.revision = action.Panel.revision;
      return publish(s);
    }
    if ("Shortcut" in action) return deliver?.({ type: "shortcut", index: action.Shortcut });
  }
  if (!current || Number(track_id) !== current) return;
  if (typeof action === "object")
    return deliver?.({ type: "jump", trackID: current, timeMS: action.Jump });
  deliver?.({
    type: "action",
    trackID: current,
    action:
      action === "Comments" ? "comments" : action === "Dislike" ? "dislike" : "endIntelligence"
  });
}

export function relayRadio({ data, session, trackID }: NormalEventMaps["event_native_radio_data"]) {
  if (!active?.opened || active.id !== session || !data || typeof data !== "object") return;
  if ("Comments" in data && (!active.expanded || data.Comments?.revision !== active.revision))
    return;
  if (!("Settings" in data) && (!Number.isSafeInteger(trackID) || !trackID || trackID < 0)) return;
  send({ Radio: { session, track_id: "Settings" in data ? null : BigInt(trackID!), data } });
}
