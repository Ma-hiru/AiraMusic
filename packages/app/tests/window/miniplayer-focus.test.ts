import { EventEmitter } from "node:events";
import { eventHandlers } from "@mahiru/app/inner/ipc/event";
import { invokeHandlers } from "@mahiru/app/inner/ipc/invoke";
import { bindSpotlight, setSpotlightEnabled } from "@mahiru/app/inner/ui-native/driver";
import { handleRadio, connectRadio, disconnectRadio } from "@mahiru/app/inner/ui-native/radio";
import {
  handlePanel,
  panelVisible,
  connectPanels,
  disconnectPanels,
  setNativeWindows
} from "@mahiru/app/inner/ui-native/panels";

vi.mock("@mahiru/app/lib/dock-cover", () => ({ MainDockCover: {} }));
vi.mock("@mahiru/app/lib/dynamic-island", () => ({ MainDynamicIsland: {} }));
import type { IpcMainEvent } from "electron";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  send: vi.fn<(packet: unknown) => Promise<void>>(async () => {}),
  openSpotlight: vi.fn(),
  getAppFrameURL: vi.fn(),
  getId: vi.fn(),
  fromWebContents: vi.fn(),
  showMainFromTray: vi.fn(),
  checkAndShow: vi.fn()
}));

vi.mock("@/constants/store", () => ({ MainCacheStoreConstants: {} }));
vi.mock("@/lib/runtime", () => ({ MainRuntime: {} }));
vi.mock("@/lib/key-value-store", () => ({ MainStoreForConfig: {}, MainStoreForRenderer: {} }));
vi.mock("@/utils/merge", () => ({ mergeCacheStoreConfig: vi.fn() }));
vi.mock("electron", () => ({
  app: {},
  dialog: {},
  globalShortcut: { register: () => true, unregister: vi.fn() },
  BrowserWindow: { fromWebContents: mocks.fromWebContents }
}));
vi.mock("@/lib/tray", () => ({ MainTray: {} }));
vi.mock("@/lib/handle", () => ({
  MainHandle: {
    get: () => ({
      services: {
        uiNative: { available: true, send: mocks.send, openSpotlight: mocks.openSpotlight }
      }
    })
  }
}));
vi.mock("@/lib/log", () => ({
  Log: { debug: vi.fn() },
  runWithLogContext: (_: unknown, run: () => unknown) => run()
}));
vi.mock("@/lib/window-preset", () => ({ MainWindowPreset: {} }));
vi.mock("@/lib/window-creator", () => ({ MainWindowCreator: {} }));
vi.mock("@/lib/window-manager", () => ({ MainWindowManager: mocks }));

const event = { sender: {} } as IpcMainEvent;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.fromWebContents.mockReturnValue({});
  mocks.getId.mockReturnValue("miniplayer");
});

it("Web 托盘先收起面板再激活主窗口，其他窗口仍走普通显示流程", () => {
  const tray = {
    setIgnoreMouseEvents: vi.fn(),
    setOpacity: vi.fn(),
    setPosition: vi.fn(),
    isFocused: () => true,
    blur: vi.fn()
  };
  mocks.fromWebContents.mockReturnValue(tray);
  mocks.getId.mockReturnValue("tray");
  eventHandlers.event_window_check_and_show(event, "main");
  expect(tray.blur).toHaveBeenCalledBefore(mocks.showMainFromTray);
  expect(mocks.checkAndShow).not.toHaveBeenCalled();
  mocks.getId.mockReturnValue("display");
  eventHandlers.event_window_check_and_show(event, "main");
  expect(mocks.showMainFromTray).toHaveBeenCalledOnce();
  expect(mocks.checkAndShow).toHaveBeenCalledExactlyOnceWith("main");
});

it.each([
  ["display", ["display"]],
  ["comments", ["display", "comments"]],
  ["image", ["display", "comments", "image"]],
  ["main", ["display", "comments", "image", "main"]]
])("uses the first existing window when %s is available", (available, expected) => {
  mocks.checkAndShow.mockImplementation((target: string) => (target === available ? {} : null));

  eventHandlers.event_miniplayer_focus_window(event, undefined);

  expect(mocks.checkAndShow.mock.calls.flat()).toEqual(expected);
});

it("ignores the mini-player action from a different window", () => {
  mocks.getId.mockReturnValue("display");
  eventHandlers.event_miniplayer_focus_window(event, undefined);
  expect(mocks.checkAndShow).not.toHaveBeenCalled();
});

function request(id: string) {
  const url = id === "miniplayer" ? "http://localhost:5173/mini.html" : "http://localhost:5173/";
  const frame = { url };
  mocks.getId.mockReturnValue(id);
  mocks.getAppFrameURL.mockReturnValue(url);
  return { sender: { mainFrame: frame }, senderFrame: frame } as never;
}

it("只接受主窗口顶层页面发送的布尔自动弹窗许可", () => {
  const send = eventHandlers.event_native_auto_popups;
  send(request("display"), true);
  send({ sender: { mainFrame: {} }, senderFrame: {} } as never, true);
  send(request("main"), "true" as never);
  expect(mocks.send).not.toHaveBeenCalled();
  send(request("main"), true);
  expect(mocks.send).toHaveBeenLastCalledWith({ Global: { AutoPopups: true } });
  send(request("main"), false);
  expect(mocks.send).toHaveBeenLastCalledWith({ Global: { AutoPopups: false } });
});

it.each(["main", "miniplayer"])("%s 等待 Spotlight 真实开窗结果", async (id) => {
  const e = request(id);
  setSpotlightEnabled(true);
  bindSpotlight({ key: "J", modifiers: ["ctrl"] });
  mocks.openSpotlight.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(invokeHandlers.invoke_open_spotlight(e, undefined)).resolves.toBe(true);
  await expect(invokeHandlers.invoke_open_spotlight(e, undefined)).resolves.toBe(false);
  setSpotlightEnabled(false);
  await expect(invokeHandlers.invoke_open_spotlight(e, undefined)).resolves.toBe(false);
  expect(mocks.openSpotlight).toHaveBeenCalledTimes(2);
});

it("拒绝其他窗口或子 frame 发出的打开请求", async () => {
  setSpotlightEnabled(true);
  bindSpotlight({ key: "J", modifiers: ["ctrl"] });
  const child = { sender: { mainFrame: {} }, senderFrame: {} } as never;
  await expect(invokeHandlers.invoke_open_spotlight(child, undefined)).resolves.toBe(false);
  await expect(invokeHandlers.invoke_open_spotlight(request("display"), undefined)).resolves.toBe(
    false
  );
  expect(mocks.openSpotlight).not.toHaveBeenCalled();
});

it("macOS 红绿灯仅允许窗口自己的顶层页面控制", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "darwin" });
  try {
    const setWindowButtonVisibility = vi.fn();
    mocks.fromWebContents.mockReturnValue({ setWindowButtonVisibility });
    const send = eventHandlers.event_window_traffic_light;
    const data = { type: "main", enabled: false } as const;
    send(request("miniplayer"), data);
    send({ sender: { mainFrame: {} }, senderFrame: {} } as never, data);
    send(request("main"), { ...data, enabled: "false" } as never);
    expect(setWindowButtonVisibility).not.toHaveBeenCalled();
    send(request("main"), data);
    expect(setWindowButtonVisibility).toHaveBeenCalledExactlyOnceWith(false);
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

it("主窗口通过 IPC 打开 Radio 保留原生桌面歌词会话", async () => {
  const main = Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(),
    isDestroyed: () => false,
    isVisible: () => true,
    hide: vi.fn()
  });
  mocks.get.mockImplementation((id) => (id === "main" ? main : undefined));
  const e = request("main");
  connectPanels(vi.fn());
  connectRadio(vi.fn());
  try {
    setNativeWindows({ lyric: true, radio: true, mini: false, tray: false }, vi.fn());
    const lyric = invokeHandlers.invoke_native_panel(e, "lyric");
    const { OpenPanel } = mocks.send.mock.calls.at(-1)![0] as { OpenPanel: { session: number } };
    handlePanel({ panel: "lyric", session: OpenPanel.session, action: "Opened", track_id: null });
    expect(await lyric).toBe(true);
    const radio = invokeHandlers.invoke_open_radio(e, undefined);
    const { OpenRadio } = mocks.send.mock.calls.at(-1)![0] as { OpenRadio: number };
    handleRadio({ session: OpenRadio, action: "Opened", track_id: null });
    expect(await radio).toBe(true);
    expect(panelVisible("lyric")).toBe(true);
    expect(mocks.send).not.toHaveBeenCalledWith(
      expect.objectContaining({ ClosePanel: expect.anything() })
    );
  } finally {
    disconnectRadio(true);
    disconnectPanels(true);
    setNativeWindows({ lyric: false, radio: false, mini: false, tray: false }, vi.fn());
  }
});
