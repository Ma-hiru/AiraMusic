import { eventHandlers } from "@mahiru/app/inner/ipc/event";

vi.mock("@mahiru/app/lib/dock-cover", () => ({ MainDockCover: {} }));
vi.mock("@mahiru/app/lib/dynamic-island", () => ({ MainDynamicIsland: {} }));
import type { IpcMainEvent } from "electron";

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  getId: vi.fn(),
  fromWebContents: vi.fn(),
  checkAndShow: vi.fn()
}));

vi.mock("electron", () => ({ BrowserWindow: { fromWebContents: mocks.fromWebContents } }));
vi.mock("@/lib/tray", () => ({ MainTray: {} }));
vi.mock("@/lib/handle", () => ({
  MainHandle: { get: () => ({ services: { uiNative: { send: mocks.send } } }) }
}));
vi.mock("@/lib/log", () => ({
  Log: {},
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

it.each(["main", "miniplayer"])("%s 的播放列表按钮只打开 Spotlight", (id) => {
  mocks.getId.mockReturnValue(id);
  mocks.send.mockResolvedValue(undefined);
  eventHandlers.event_open_spotlight(event, undefined);
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith("OpenSpotlight");
  expect(mocks.checkAndShow).not.toHaveBeenCalled();
});

it("拒绝其他窗口或子 frame 发出的打开请求", () => {
  eventHandlers.event_open_spotlight({ ...event, senderFrame: {} } as IpcMainEvent, undefined);
  mocks.getId.mockReturnValue("display");
  eventHandlers.event_open_spotlight(event, undefined);
  expect(mocks.send).not.toHaveBeenCalled();
});
