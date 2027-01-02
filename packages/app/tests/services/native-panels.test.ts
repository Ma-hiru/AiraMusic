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
  nativeWindowsEnabled,
  setNativeWindows as applyNativeWindows
} from "../../src/inner/ui-native/panels";

type Panel = Extract<IPCTransportNotifyData, { Panel: unknown }>["Panel"];
const mock = vi.hoisted(() => ({
  send: vi.fn<(packet: unknown) => Promise<void>>(async () => {}),
  deliver: vi.fn(),
  get: vi.fn(),
  restore: vi.fn(),
  showMainFromTray: vi.fn(),
  create: vi.fn(),
  exit: vi.fn(),
  available: true
}));
vi.mock("@/lib/handle", () => ({
  MainHandle: { get: () => ({ services: { uiNative: mock }, exit: mock.exit }) }
}));
vi.mock("@/lib/window-manager", () => ({
  MainWindowManager: {
    get: mock.get,
    checkAndShow: mock.restore,
    showMainFromTray: mock.showMainFromTray
  }
}));
vi.mock("../../src/inner/ui-native/driver", () => ({ send: mock.send }));

function setNativeWindows(next: Parameters<typeof applyNativeWindows>[0]) {
  applyNativeWindows(next, mock.create);
}

function webWindow(visible = false) {
  let destroyed = false;
  const win = Object.assign(new EventEmitter(), {
    isVisible: () => visible,
    isDestroyed: () => destroyed,
    show: vi.fn(() => {
      visible = true;
      win.emit("show");
    }),
    destroy: vi.fn(() => {
      destroyed = true;
      win.emit("closed");
    })
  });
  return win;
}

const allNative = { mini: true, lyric: true, tray: true, radio: true };
const allWeb = { mini: false, lyric: false, tray: false, radio: false };
const main = Object.assign(new EventEmitter(), {
  webContents: new EventEmitter(),
  isVisible: (): boolean => true,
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
  mock.create.mockReset().mockImplementation(() => webWindow(true));
  mock.get.mockImplementation((kind: string) => (kind === "main" ? main : undefined));
  connectPanels(mock.deliver);
  connectRadio(mock.deliver);
});
afterEach(() => {
  disconnectPanels(true);
  disconnectRadio(true);
  setNativeWindows(allWeb);
  vi.restoreAllMocks();
  vi.useRealTimers();
});
it("收到渲染进程的开启偏好后才释放隐藏的网页窗口，不销毁可见窗口", async () => {
  expect(nativeWindowsEnabled("mini")).toBe(false);
  expect(await openPanel("mini")).toBe(false);
  const mini = { isVisible: () => false, destroy: vi.fn() };
  const tray = { isVisible: () => true, getOpacity: () => 1, destroy: vi.fn() };
  mock.get.mockImplementation((kind: string) =>
    kind === "miniplayer" ? mini : kind === "tray" ? tray : kind === "main" ? main : undefined
  );
  setNativeWindows(allNative);
  expect(mini.destroy).toHaveBeenCalledOnce();
  expect(tray.destroy).not.toHaveBeenCalled();
  mock.available = false;
  expect(await openPanel("tray")).toBe(false);
  expect(mock.send).not.toHaveBeenCalled();
});
it("迷你播放器合并重复打开，只在确认成功后隐藏主窗口，切回时移除订阅", async () => {
  setNativeWindows(allNative);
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
  setNativeWindows(allNative);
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
it("原生服务崩溃时恢复主窗口和原版歌词，清掉所有会话", async () => {
  setNativeWindows(allNative);
  const mini = await opened("mini");
  const lyric = await opened("lyric");
  const tray = await opened("tray");
  expect(mock.deliver).toHaveBeenLastCalledWith({
    type: "state",
    mini: mini.session,
    lyric: lyric.session,
    tray: tray.session
  });
  disconnectPanels(false);
  expect(mock.restore).toHaveBeenCalledWith(main);
  expect(mock.deliver).toHaveBeenLastCalledWith({ type: "action", action: "RestoreLyrics" });
  expect(main.listenerCount("show")).toBe(0);
  expect(main.webContents.listenerCount("did-start-loading")).toBe(0);
  expect(await openPanel("mini")).toBe(false);
});
it("关闭总开关时将已打开的 Radio 交给 Web，主窗保持隐藏", async () => {
  setNativeWindows(allNative);
  const pending = openRadio();
  const { OpenRadio: session } = mock.send.mock.calls.at(-1)![0] as { OpenRadio: number };
  handleRadio({ session, track_id: null, action: "Opened" });
  expect(await pending).toBe(true);
  const web = webWindow();
  mock.create.mockReturnValueOnce(web);
  setNativeWindows(allWeb);
  expect(mock.create).toHaveBeenCalledExactlyOnceWith("radio");
  expect(mock.send).not.toHaveBeenCalledWith({ CloseRadio: session });
  web.emit("ready-to-show");
  expect(web.show).toHaveBeenCalledOnce();
  expect(mock.send).toHaveBeenCalledWith({ CloseRadio: session });
  expect(mock.restore).not.toHaveBeenCalled();
});

it("Web Radio 在原生确认后才释放，切换失败和迟到回执都保留来源窗口", () => {
  const web = webWindow(true);
  vi.spyOn(main, "isVisible").mockReturnValue(false);
  mock.get.mockImplementation((kind) =>
    kind === "radio" ? web : kind === "main" ? main : undefined
  );
  const enable = () => {
    setNativeWindows(allNative);
    return (mock.send.mock.calls.at(-1)![0] as { OpenRadio: number }).OpenRadio;
  };
  const expired = enable();
  vi.advanceTimersByTime(2600);
  expect(web.destroy).not.toHaveBeenCalled();
  setNativeWindows(allWeb);
  const session = enable();
  handleRadio({ session: expired, action: "Opened", track_id: null });
  expect(web.destroy).not.toHaveBeenCalled();
  handleRadio({ session, action: "Opened", track_id: null });
  expect(web.destroy).toHaveBeenCalledOnce();
  expect(main.hide).not.toHaveBeenCalled();
  expect(mock.restore).not.toHaveBeenCalled();
  main.emit("show");
  expect(mock.send).toHaveBeenCalledWith({ CloseRadio: session });
});

it("Radio 切回原生时取消未就绪的 Web 窗口，Web 超时才恢复主窗口", async () => {
  setNativeWindows(allNative);
  const pending = openRadio();
  const { OpenRadio: session } = mock.send.mock.calls.at(-1)![0] as { OpenRadio: number };
  handleRadio({ session, track_id: null, action: "Opened" });
  expect(await pending).toBe(true);
  const cancelled = webWindow();
  const stalled = webWindow();
  mock.create.mockReturnValueOnce(cancelled).mockReturnValueOnce(stalled);
  setNativeWindows(allWeb);
  setNativeWindows(allNative);
  expect(cancelled.destroy).toHaveBeenCalledOnce();
  cancelled.emit("ready-to-show");
  expect(cancelled.show).not.toHaveBeenCalled();
  expect(mock.send).not.toHaveBeenCalledWith({ CloseRadio: session });
  expect(mock.restore).not.toHaveBeenCalled();
  setNativeWindows(allWeb);
  vi.advanceTimersByTime(5100);
  expect(stalled.destroy).toHaveBeenCalledOnce();
  expect(mock.restore).toHaveBeenCalledExactlyOnceWith(main);
});
it("原生托盘只允许当前会话打开并激活主窗口", async () => {
  setNativeWindows(allNative);
  const tray = await opened("tray");
  handlePanel({ ...tray, track_id: null, action: "ShowMain" });
  closePanel("tray");
  handlePanel({ ...tray, track_id: null, action: "ShowMain" });
  expect(mock.showMainFromTray).toHaveBeenCalledOnce();
});

it("仅接收当前会话对应的控件和曲目事件，退出操作只属于托盘", async () => {
  setNativeWindows(allNative);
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
  setNativeWindows(allNative);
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

it("单独切换歌词、迷你播放器和托盘时只清理目标面板", async () => {
  setNativeWindows(allNative);
  await opened("mini");
  await opened("lyric");
  await opened("tray");
  mock.deliver.mockClear();
  setNativeWindows({ ...allNative, lyric: false });
  expect(mock.create).toHaveBeenCalledExactlyOnceWith("lyric");
  expect(await openPanel("lyric")).toBe(false);
  expect(panelVisible("tray")).toBe(true);
  expect(panelVisible("mini")).toBe(true);
  expect(mock.restore).not.toHaveBeenCalled();
  setNativeWindows({ ...allNative, lyric: false, tray: false });
  expect(await openPanel("tray")).toBe(false);
  expect(panelVisible("mini")).toBe(true);
  expect(nativeWindowsEnabled("radio")).toBe(true);
  setNativeWindows({ ...allNative, mini: false });
  expect(await openPanel("mini")).toBe(false);
  expect(mock.restore).not.toHaveBeenCalled();
  expect(mock.create).toHaveBeenLastCalledWith("miniplayer");
  await opened("lyric");
});

it("关闭 Radio 不关歌词，切换其他偏好也不会误关 Radio", async () => {
  setNativeWindows(allNative);
  await opened("lyric");
  const pending = openRadio();
  const { OpenRadio: session } = mock.send.mock.calls.at(-1)![0] as { OpenRadio: number };
  handleRadio({ session, track_id: null, action: "Opened" });
  expect(await pending).toBe(true);
  setNativeWindows({ ...allNative, tray: false });
  expect(mock.send).not.toHaveBeenCalledWith({ CloseRadio: session });
  setNativeWindows({ ...allNative, radio: false });
  expect(mock.send).toHaveBeenCalledWith({ CloseRadio: session });
  expect(nativeWindowsEnabled("radio")).toBe(false);
  expect(panelVisible("lyric")).toBe(true);
});
it("关闭尚未确认的原生面板后忽略迟到的 Opened", async () => {
  setNativeWindows(allNative);
  const pending = openPanel("mini");
  const req = last();
  setNativeWindows({ ...allNative, mini: false });
  ack(req);
  expect(await pending).toBe(false);
  expect(main.hide).not.toHaveBeenCalled();
  expect(panelPending("mini")).toBe(false);
});

it("关闭总开关时等待 Web 歌词和 Mini 分别显示，切换中不弹出主窗口", async () => {
  setNativeWindows(allNative);
  await opened("mini");
  await opened("lyric");
  await opened("tray");
  const mini = webWindow();
  const lyric = webWindow();
  mock.create.mockImplementation((name) => (name === "lyric" ? lyric : mini));
  setNativeWindows(allWeb);
  expect(panelVisible("tray")).toBe(false);
  expect(panelVisible("mini")).toBe(true);
  expect(panelVisible("lyric")).toBe(true);
  mini.emit("ready-to-show");
  expect(mini.show).toHaveBeenCalledOnce();
  expect(panelVisible("mini")).toBe(false);
  expect(panelVisible("lyric")).toBe(true);
  lyric.show();
  expect(panelVisible("lyric")).toBe(false);
  expect(mock.restore).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(["lyric", "mini"] as const)("Web %s 切到 GPUI 仅在确认开窗后销毁旧窗口", (panel) => {
  const source = webWindow(true);
  vi.spyOn(main, "isVisible").mockReturnValue(panel !== "mini");
  mock.get.mockImplementation((kind) =>
    kind === "main" ? main : kind === (panel === "mini" ? "miniplayer" : panel) ? source : undefined
  );
  setNativeWindows(allNative);
  expect(last().panel).toBe(panel);
  expect(source.destroy).not.toHaveBeenCalled();
  ack();
  expect(source.destroy).toHaveBeenCalledOnce();
  expect(panelVisible(panel)).toBe(true);
  expect(main.hide).not.toHaveBeenCalled();
  expect(mock.restore).not.toHaveBeenCalled();
});

it("原生开窗超时保留 Web 版，切换途中关闭的窗口不会被旧回执重新打开", () => {
  const source = webWindow(true);
  mock.get.mockImplementation((kind) =>
    kind === "main" ? main : kind === "lyric" ? source : undefined
  );
  setNativeWindows(allNative);
  vi.advanceTimersByTime(2600);
  expect(source.destroy).not.toHaveBeenCalled();
  setNativeWindows(allWeb);
  setNativeWindows(allNative);
  const req = last();
  source.destroy();
  ack(req);
  expect(panelPending("lyric")).toBe(false);
  expect(mock.send).toHaveBeenCalledWith({ ClosePanel: { panel: "lyric", session: req.session } });
});

it("Web Mini 加载中切回原生保留原会话，超时则恢复主窗口", async () => {
  setNativeWindows(allNative);
  await opened("mini");
  const cancelled = webWindow();
  const stalled = webWindow();
  mock.create.mockReturnValueOnce(cancelled).mockReturnValueOnce(stalled);
  setNativeWindows(allWeb);
  setNativeWindows(allNative);
  expect(cancelled.destroy).toHaveBeenCalledOnce();
  cancelled.emit("ready-to-show");
  expect(cancelled.show).not.toHaveBeenCalled();
  expect(panelVisible("mini")).toBe(true);
  expect(mock.restore).not.toHaveBeenCalled();
  setNativeWindows(allWeb);
  vi.advanceTimersByTime(5100);
  expect(stalled.destroy).toHaveBeenCalledOnce();
  expect(panelVisible("mini")).toBe(false);
  expect(mock.restore).toHaveBeenCalledExactlyOnceWith(main);
});

it("重连保留开窗承诺，重新发布会话，已隐藏的主窗不重复交接", async () => {
  setNativeWindows(allNative);
  const pending = openPanel("mini");
  const old = last();
  connectPanels(mock.deliver);
  const retry = last();
  expect(retry.session).not.toBe(old.session);
  ack(old);
  expect(main.hide).not.toHaveBeenCalled();
  ack(retry);
  expect(await pending).toBe(true);
  vi.spyOn(main, "isVisible").mockReturnValue(false);
  connectPanels(mock.deliver);
  ack();
  expect(main.hide).toHaveBeenCalledOnce();
  expect(mock.deliver).toHaveBeenLastCalledWith(expect.objectContaining({ mini: last().session }));
  expect(mock.restore).not.toHaveBeenCalled();
});

it("歌词重连超时后恢复 Web 版，主动关闭的窗口不会重开", async () => {
  setNativeWindows(allNative);
  await opened("lyric");
  connectPanels(mock.deliver);
  vi.advanceTimersByTime(2600);
  expect(mock.deliver).toHaveBeenLastCalledWith({ type: "action", action: "RestoreLyrics" });
  mock.send.mockClear();
  connectPanels(mock.deliver);
  expect(mock.send).not.toHaveBeenCalled();
});
