import { globalShortcut } from "electron";
import type { MessageData } from "@mahiru/ipc/types";

import { nativeTheme } from "../../src/inner/ui-native/theme";
import { nativeLyrics } from "../../src/inner/ui-native/player";
import { setNativeNotifications } from "../../src/inner/ui-native/notifications";
import {
  accelerator,
  releaseSpotlight,
  registerSpotlight
} from "../../src/inner/ui-native/shortcut";
import {
  handleUINativeNotify,
  registerUINativeIPCSync,
  disconnectUINativeIPCSync
} from "../../src/inner/ui-native";
import {
  bindSpotlight,
  showNativeOSD,
  syncAutoPopups,
  setSpotlightEnabled
} from "../../src/inner/ui-native/driver";

const mocks = vi.hoisted(() => ({
  isDev: false,
  send: vi.fn(async () => {}),
  commit: vi.fn(),
  unsubscribe: vi.fn(),
  broadcast: vi.fn(),
  checker: vi.fn(),
  listen: vi.fn()
}));
vi.mock("electron", () => ({ globalShortcut: { register: vi.fn(), unregister: vi.fn() } }));
vi.mock("@/lib/runtime", () => ({ MainRuntime: mocks }));
vi.mock("@/lib/log", () => ({ Log: { warn: vi.fn() } }));
vi.mock("@/lib/window-manager", () => ({ MainWindowManager: { getId: () => "main" } }));
vi.mock("@/lib/window-preset", () => ({ MainWindowPreset: {} }));
vi.mock("@/lib/window-creator", () => ({ MainWindowCreator: {} }));
vi.mock("@/lib/handle", () => ({
  MainHandle: { get: () => ({ services: { uiNative: { send: mocks.send } } }) }
}));
vi.mock("@mahiru/ipc/main", () => ({
  MainIPC: {
    MessageChannel: {
      commitAll: mocks.broadcast,
      commit: mocks.commit,
      addForwardChecker: mocks.checker,
      listen: mocks.listen
    }
  }
}));

describe("Spotlight 系统快捷键", () => {
  it("只允许带修饰键的有效组合，注册冲突不会丢失旧键", () => {
    const onToggle = vi.fn();
    expect(accelerator({ key: "J" })).toBeNull();
    expect(accelerator({ key: "shift+K", modifiers: ["ctrl"] })).toBeNull();
    const first = { key: "j", modifiers: ["shift", "ctrl"] as ("ctrl" | "shift")[] };
    vi.mocked(globalShortcut.register).mockReturnValueOnce(true).mockReturnValueOnce(false);
    expect(registerSpotlight(first, onToggle)).toBe("");
    expect(registerSpotlight(first, onToggle)).toBe("");
    expect(registerSpotlight({ ...first, key: "K" }, onToggle)).toContain("占用");
    expect(globalShortcut.register).toHaveBeenCalledTimes(2);
    expect(globalShortcut.unregister).not.toHaveBeenCalled();
    releaseSpotlight();
    expect(globalShortcut.unregister).toHaveBeenCalledWith("Control+Shift+J");
  });
});
describe("ui-native 中转", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isDev = false;
    mocks.checker.mockReturnValue(mocks.unsubscribe);
    mocks.listen.mockReturnValue(mocks.unsubscribe);
  });
  afterEach(() => {
    disconnectUINativeIPCSync();
    setNativeNotifications(false);
    syncAutoPopups(false);
  });

  it.each([true, false])("先同步 MainRuntime.isDev=%s，再同步可能触发引导的状态", (isDev) => {
    mocks.isDev = isDev;
    registerUINativeIPCSync(vi.fn());
    expect(mocks.send).toHaveBeenNthCalledWith(1, { Global: { AppMode: { is_dev: isDev } } });
  });

  it("自动弹窗默认关闭，登录先于服务就绪时补发许可，退出不改通知偏好", () => {
    const sync = vi.fn();
    setNativeNotifications(true);
    registerUINativeIPCSync(sync);
    expect(mocks.send).toHaveBeenCalledWith({ Global: { AutoPopups: false } });
    disconnectUINativeIPCSync();
    syncAutoPopups(true);
    mocks.send.mockClear();
    registerUINativeIPCSync(sync);
    expect(mocks.send).toHaveBeenCalledWith({ Global: { AutoPopups: true } });
    syncAutoPopups(false);
    expect(mocks.send).toHaveBeenLastCalledWith({ Global: { AutoPopups: false } });
    expect(sync).toHaveBeenLastCalledWith(true);
  });

  it("偏好未知时不接管系统通知，重新注册和断开时撤销所有订阅", () => {
    const sync = vi.fn();
    registerUINativeIPCSync(sync);
    expect(sync).toHaveBeenLastCalledWith(false);
    expect(mocks.send).toHaveBeenLastCalledWith({ Global: { Notifications: false } });
    setNativeNotifications(true);
    expect(sync).toHaveBeenLastCalledWith(true);
    registerUINativeIPCSync(sync);
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(5);
    expect(mocks.send).toHaveBeenLastCalledWith({ Global: { Notifications: true } });
    disconnectUINativeIPCSync();
    disconnectUINativeIPCSync();
    expect(mocks.unsubscribe).toHaveBeenCalledTimes(10);
    expect(sync).toHaveBeenLastCalledWith(false);
    expect(mocks.broadcast).toHaveBeenLastCalledWith({
      sender: "process",
      type: "message_deliver_ui_native_available",
      data: false
    });
    mocks.send.mockClear();
    setNativeNotifications(true);
    expect(mocks.send).not.toHaveBeenCalled();
  });
  it("转发播放模式指令，停用 Spotlight 释放快捷键并关闭原生面板", async () => {
    await handleUINativeNotify({ Player: "Shuffle" });
    await handleUINativeNotify({ Player: "CycleRepeat" });
    expect(mocks.commit.mock.calls.map(([m]) => m.data)).toEqual([
      "shuffle-toggle",
      "repeat-cycle"
    ]);
    vi.mocked(globalShortcut.register).mockReturnValueOnce(true);
    const binding = { key: "J", modifiers: ["ctrl" as const] };
    expect(bindSpotlight(binding)).toBe("");
    expect(mocks.send).toHaveBeenLastCalledWith({
      Global: { Spotlight: { enabled: true, shortcut: "Ctrl+J" } }
    });
    setSpotlightEnabled(false);
    expect(globalShortcut.unregister).toHaveBeenCalledWith("Control+J");
    expect(mocks.send).toHaveBeenLastCalledWith({
      Global: { Spotlight: { enabled: false, shortcut: "" } }
    });
    bindSpotlight(binding);
    expect(globalShortcut.register).toHaveBeenCalledOnce();
    setSpotlightEnabled(true);
  });
  it("歌词提取保留毫秒精度、过滤注音与空行、按起点排序", () => {
    const lyric = {
      data: [
        { startTime: 1300, words: [{ word: "雨" }, { word: "あめ", inlineNote: true }] },
        { startTime: 0, words: [{ word: "朝" }] },
        { isBlank: true, words: [], startTime: 10 }
      ]
    } as unknown as MessageData<"bus_deliver_track_meta">["lyric"];
    expect(nativeLyrics(lyric)).toEqual([
      { seconds: 0, text: "朝", translation: "" },
      { seconds: 1.3, text: "雨", translation: "" }
    ]);
  });
  it("同版本仅同步位置，忽略过时进度与红心，插播沿用原来源", async () => {
    const sync = vi.fn();
    setNativeNotifications(true);
    registerUINativeIPCSync(sync);
    expect(sync).toHaveBeenCalledWith(true);
    expect(mocks.send).toHaveBeenCalledWith({ Global: { Notifications: true } });
    mocks.send.mockClear();
    const forward = mocks.checker.mock.calls[0]![0];
    const meta = mocks.listen.mock.calls.find(([k]) => k === "bus_deliver_track_meta")![1];
    const progress = mocks.listen.mock.calls.find(([k]) => k === "bus_deliver_track_progress")![1];
    const item = {
      id: 42,
      sourceID: 97,
      sourceName: "playlist",
      detail: { id: 42, name: "歌曲", dt: 187456, ar: [], al: { id: 1 } }
    };
    const data = { position: 0, list: [item], version: 7, sequence: 4, senderId: "abc" };
    forward({}, { type: "bus_deliver_play_list", data });
    expect(mocks.send).toHaveBeenCalledWith({
      Global: {
        Queue: expect.objectContaining({
          tracks: [expect.objectContaining({ duration_ms: 187456 })]
        })
      }
    });
    forward({}, { type: "bus_deliver_play_list", data: { ...data, sequence: 5 } });
    forward({}, { type: "bus_deliver_play_list_position", data });
    expect(mocks.send).toHaveBeenCalledTimes(2);
    expect(mocks.send).toHaveBeenLastCalledWith({ Global: { Position: 0 } });
    const availability = mocks.listen.mock.calls.find(
      ([k]) => k === "bus_deliver_play_list_availability"
    )![1];
    availability({ senderId: "abc", version: 6, playable: [true], liked: [false] });
    expect(mocks.send).toHaveBeenCalledTimes(2);
    availability({ senderId: "abc", version: 7, playable: [false], liked: [true] });
    expect(mocks.send).toHaveBeenLastCalledWith({
      Global: { Availability: { revision: "abc:7", playable: [false], liked: [true] } }
    });
    const theme = mocks.listen.mock.calls.find(([k]) => k === "bus_deliver_theme")![1];
    theme({ theme: { mainColor: "#28ab01" } });
    expect(mocks.send).toHaveBeenLastCalledWith({
      Global: { Theme: { main_color: 0x28ab01, palette: {} } }
    });
    meta({ track: item, status: "playing", repeat: "all" });
    expect(mocks.send).toHaveBeenCalledWith({
      Global: { Track: expect.objectContaining({ id: 42n }) }
    });
    mocks.send.mockClear();
    mocks.commit.mockClear();
    progress({ trackID: 12, currentTime: 20, duration: 140 });
    await handleUINativeNotify({ Player: { Heart: 12n } });
    expect(mocks.commit).not.toHaveBeenCalled();
    expect(mocks.send).not.toHaveBeenCalled();
    progress({ trackID: 42, currentTime: 20, duration: 140, buffered: 56, immediate: true });
    expect(mocks.send).toHaveBeenLastCalledWith({
      Global: {
        Progress: { track_id: 42n, seconds: 20, duration: 140, buffered: 56, immediate: true }
      }
    });
    progress({ trackID: 42, currentTime: 21, duration: 140, buffered: NaN });
    expect(mocks.send).toHaveBeenLastCalledWith({
      Global: {
        Progress: { track_id: 42n, seconds: 21, duration: 140, buffered: 0, immediate: false }
      }
    });
    await handleUINativeNotify({ Player: { PlayNext: 42n } });
    expect(mocks.commit).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          type: "addToPlaylistNext",
          native: true,
          trackID: 42,
          sourceID: 97,
          sourceType: "playlist"
        }
      })
    );
  });
  it("详情只给主窗口发送目标类型和安全 ID，不创建窗口或触发播放", async () => {
    await handleUINativeNotify({ Detail: { Cover: 12n } });
    await handleUINativeNotify({ Detail: { Artist: 23n } });
    await handleUINativeNotify({ Detail: { Album: 34n } });
    await handleUINativeNotify({ Detail: { Album: -1n } });
    await handleUINativeNotify({ Detail: { Artist: 9007199254740993n } });
    expect(mocks.commit.mock.calls.map(([value]) => value)).toEqual(
      [
        ["cover", 12],
        ["artist", 23],
        ["album", 34]
      ].map(([kind, id]) => ({
        type: "bus_dispatch_player_action",
        sender: "process",
        receiver: "main",
        data: { type: "spotlight-detail", kind, id }
      }))
    );
  });
  it("主题跨进程保留色阶和成对的强调色，忽略无效颜色", () => {
    expect(
      nativeTheme({
        mainColor: "#333333",
        themeColors: [],
        palette: {
          primary: { 80: "#88CCff", 90: "oops" },
          accent: { fill: "#FFF123", ink: "#000000" },
          neutralVariant: { 60: "#868686" },
          unknown: { 20: "#000000" }
        }
      })
    ).toEqual({
      main_color: 0x333333,
      palette: {
        primary: { 80: 0x88ccff },
        accent: { fill: 0xfff123, ink: 0 },
        neutralVariant: { 60: 0x868686 }
      }
    });
  });
  it("OSD 参数限幅", () => {
    showNativeOSD({ text: "   " });
    showNativeOSD({ text: "音量", level: 50, durationMs: 60000 });
    expect(mocks.send).toHaveBeenCalledOnce();
    expect(mocks.send).toHaveBeenCalledWith({
      Osd: { text: "音量", level: 1, icon: "Info", duration_ms: 5000 }
    });
  });
});
