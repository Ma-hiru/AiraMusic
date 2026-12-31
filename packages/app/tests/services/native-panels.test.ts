import { EventEmitter } from "node:events";
import type { IPCTransportNotifyData } from "@mahiru/ui-native";

import {
  openRadio,
  handleRadio,
  connectRadio,
  disconnectRadio
} from "../../src/inner/ui-native/radio";
import {
  openPanel,
  closePanel,
  relayPanel,
  handlePanel,
  panelPending,
  panelVisible,
  connectPanels,
  disconnectPanels,
  setNativeWindows,
  nativeWindowsEnabled
} from "../../src/inner/ui-native/panels";

type Panel = Extract<IPCTransportNotifyData, { Panel: unknown }>["Panel"];
const mock = vi.hoisted(() => ({
  send: vi.fn<(packet: unknown) => Promise<void>>(async () => {}),
  deliver: vi.fn(),
  get: vi.fn(),
  restore: vi.fn(),
  exit: vi.fn(),
  available: true
}));
vi.mock("@/lib/handle", () => ({
  MainHandle: { get: () => ({ services: { uiNative: mock }, exit: mock.exit }) }
}));
vi.mock("@/lib/window-manager", () => ({
  MainWindowManager: { get: mock.get, checkAndShow: mock.restore }
}));
vi.mock("../../src/inner/ui-native/driver", () => ({ send: mock.send }));
const main = Object.assign(new EventEmitter(), {
  webContents: new EventEmitter(),
  isVisible: () => true,
  isDestroyed: () => false,
  hide: vi.fn()
});
const last = () =>
  (mock.send.mock.calls.at(-1)![0] as { OpenPanel: Pick<Panel, "panel" | "session"> }).OpenPanel;
function ack(request = last()) {
  handlePanel({ ...request, track_id: null, action: "Opened" });
}
async function opened(panel: Panel["panel"]) {
  const ready = openPanel(panel);
  const req = last();
  ack(req);
  expect(await ready).toBe(true);
  return req;
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mock.available = true;
  mock.get.mockImplementation((kind: string) => (kind === "main" ? main : undefined));
  connectPanels(mock.deliver);
  connectRadio(mock.deliver);
});
afterEach(() => {
  disconnectPanels(true);
  disconnectRadio(true);
  setNativeWindows(false);
  vi.useRealTimers();
});
it("收到渲染进程的开启偏好后才释放隐藏的网页窗口，不销毁可见窗口", async () => {
  expect(nativeWindowsEnabled()).toBe(false);
  expect(await openPanel("mini")).toBe(false);
  const mini = { isVisible: () => false, destroy: vi.fn() };
  const tray = { isVisible: () => true, getOpacity: () => 1, destroy: vi.fn() };
  mock.get.mockImplementation((kind: string) =>
    kind === "miniplayer" ? mini : kind === "tray" ? tray : main
  );
  setNativeWindows(true);
  expect(mini.destroy).toHaveBeenCalledOnce();
  expect(tray.destroy).not.toHaveBeenCalled();
  mock.available = false;
  expect(await openPanel("tray")).toBe(false);
  expect(mock.send).not.toHaveBeenCalled();
});
it("迷你播放器合并重复打开，只在确认成功后隐藏主窗口，切回时移除订阅", async () => {
  setNativeWindows(true);
  const ready = openPanel("mini");
  expect(openPanel("mini")).toBe(ready);
  expect(panelPending("mini")).toBe(true);
  expect(main.hide).not.toHaveBeenCalled();
  const req = last();
  ack(req);
  ack(req);
  expect(await ready).toBe(true);
  expect(main.hide).toHaveBeenCalledOnce();
  main.emit("show");
  expect(panelVisible("mini")).toBe(false);
  expect(mock.send).toHaveBeenCalledWith({ ClosePanel: { panel: "mini", session: req.session } });
  expect(main.webContents.listenerCount("did-start-loading")).toBe(0);
  expect(mock.restore).not.toHaveBeenCalled();
});
it("发送失败、未就绪、超时及旧回执不会接管新窗口", async () => {
  setNativeWindows(true);
  mock.send.mockRejectedValueOnce(new Error("pipe closed"));
  expect(await openPanel("mini")).toBe(false);
  const pending = openPanel("mini");
  const old = last();
  vi.advanceTimersByTime(2600);
  expect(await pending).toBe(false);
  const next = openPanel("mini");
  const req = last();
  ack(old);
  handlePanel({ ...req, track_id: null, action: "Failed" });
  expect(await next).toBe(false);
  expect(main.hide).not.toHaveBeenCalled();
  expect(main.webContents.listenerCount("did-start-loading")).toBe(0);
});
it.each(["crash", "disable"])("%s 时恢复主窗口和原版歌词，清掉所有会话", async (reason) => {
  setNativeWindows(true);
  const mini = await opened("mini");
  const lyric = await opened("lyric");
  const tray = await opened("tray");
  expect(mock.deliver).toHaveBeenLastCalledWith({
    type: "state",
    mini: mini.session,
    lyric: lyric.session,
    tray: tray.session
  });
  if (reason === "crash") disconnectPanels(false);
  else setNativeWindows(false);
  expect(mock.restore).toHaveBeenCalledWith(main);
  expect(mock.deliver).toHaveBeenLastCalledWith({ type: "action", action: "RestoreLyrics" });
  expect(main.listenerCount("show")).toBe(0);
  expect(main.webContents.listenerCount("did-start-loading")).toBe(0);
  expect(await openPanel("mini")).toBe(false);
});
it("总开关也会关闭已打开的 Radio", async () => {
  setNativeWindows(true);
  const pending = openRadio();
  const { OpenRadio: session } = mock.send.mock.calls.at(-1)![0] as { OpenRadio: number };
  handleRadio({ session, track_id: null, action: "Opened" });
  expect(await pending).toBe(true);
  setNativeWindows(false);
  expect(mock.send).toHaveBeenCalledWith({ CloseRadio: session });
  expect(mock.restore).toHaveBeenCalledWith(main);
});
it("仅接收当前会话对应的控件和曲目事件，退出操作只属于托盘", async () => {
  setNativeWindows(true);
  const lyric = await opened("lyric");
  const tray = await opened("tray");
  mock.deliver.mockClear();
  mock.send.mockClear();
  handlePanel({ ...lyric, track_id: 1n, action: "Quit" }, 1);
  handlePanel({ ...lyric, track_id: 1n, action: { Jump: 420 } }, 2);
  handlePanel({ ...tray, track_id: null, action: { Font: 18 } });
  relayPanel({
    ...lyric,
    data: { Mini: { fm: false, tag: "", lyrics: false, queue: false, comments: false } }
  });
  expect(mock.send).not.toHaveBeenCalled();
  expect(mock.deliver).not.toHaveBeenCalled();
  expect(mock.exit).not.toHaveBeenCalled();
  handlePanel({ ...lyric, track_id: 2n, action: { Jump: 420 } }, 2);
  expect(mock.deliver).toHaveBeenCalledWith({ type: "jump", trackID: 2, timeMS: 420 });
  handlePanel({ ...tray, track_id: null, action: "Quit" });
  closePanel("tray");
  handlePanel({ ...tray, track_id: null, action: "Quit" });
  expect(mock.exit).toHaveBeenCalledOnce();
  main.webContents.emit("did-start-loading");
  expect(panelVisible("lyric")).toBe(false);
});

it("主窗口销毁后仍可清理已展示和等待中的面板", async () => {
  let destroyed = false;
  const contents = new EventEmitter();
  const win = Object.assign(new EventEmitter(), {
    isVisible: () => true,
    isDestroyed: () => destroyed,
    hide: vi.fn()
  });
  Object.defineProperty(win, "webContents", {
    get() {
      if (destroyed) throw new TypeError("Object has been destroyed");
      return contents;
    }
  });
  mock.get.mockImplementation((type) => (type === "main" ? win : undefined));
  setNativeWindows(true);
  await opened("lyric");
  await opened("mini");
  const pending = openPanel("tray");
  destroyed = true;
  disconnectPanels(true);
  expect(await pending).toBe(false);
  expect(panelPending("mini")).toBe(false);
  expect(panelPending("lyric")).toBe(false);
  expect(mock.restore).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
