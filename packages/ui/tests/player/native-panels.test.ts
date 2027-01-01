import { act, renderHook } from "@testing-library/react";
import { useNativePanels } from "@mahiru/ui/wins/main/hooks/use-native-panels";
import { toggleDesktopLyrics } from "@mahiru/ui/common/hooks/use-desktop-lyrics";
import { NeteaseSettings } from "@mahiru/ui/common/netease/models/netease-settings";
import type { MessageData, NormalEventMaps } from "@mahiru/ipc/types";

type Meta = MessageData<"bus_deliver_track_meta">;
type Message = MessageData<"message_deliver_native_panel">;
type Packet = NormalEventMaps["event_native_panel_data"];
const mock = vi.hoisted(() => ({
  send: vi.fn<(name: string, data: Packet | string) => void | Promise<boolean>>(),
  listen: vi.fn<(name: string, from: string, callback: (msg: Message) => void) => () => void>(() =>
    vi.fn()
  ),
  player: {
    current: { track: { id: 18 } },
    paused: true,
    audio: { progress: { trackID: 18 }, seekExact: vi.fn(), play: vi.fn() }
  },
  wiki: vi.fn(),
  dispatch: vi.fn(),
  showLyrics: vi.fn(),
  queue: vi.fn(),
  toggle: vi.fn(),
  listener: vi.fn(() => vi.fn()),
  settings: {
    preference: {
      nativeWindows: true,
      nativeDesktopLyrics: true,
      nativeLyricInfoWhenLocked: true,
      nativeLyricCurrentOnly: false,
      nativeSpotlight: true,
      useWaveMiniPlayerProgress: true,
      useMiniPlayerTrackStyleTag: true
    },
    shortcuts: {},
    performance: { usePlayerFluid: true, playerFluidSpeed: 5 }
  }
}));
vi.mock("@mahiru/ipc/renderer", () => ({
  RendererIPC: { NormalChannel: { send: mock.send }, MessageChannel: { listen: mock.listen } }
}));
vi.mock("@/common/lib/log", () => ({ Log: { warn: vi.fn() } }));
vi.mock("@/common/store/settings", () => ({ useSettings: () => mock.settings }));
vi.mock("@/common/lib/window", () => ({
  RendererWindow: {
    lyric: {
      isShow: false,
      opened: false,
      addListener: mock.listener,
      reactReadyAwait: mock.showLyrics
    },
    comment: { opened: false, addListener: mock.listener },
    display: { opened: false, addListener: mock.listener }
  }
}));
vi.mock("@/common/lib/bus", () => ({
  RendererIPCMessageBus: { playerAction: { dispatch: mock.dispatch } }
}));
vi.mock("@/common/lib/open-play-list-display", () => ({ openPlayerQueue: mock.queue }));
vi.mock(
  "@/common/netease/models",
  async () => import("@mahiru/ui/common/netease/models/netease-settings")
);
vi.mock("@/common/netease/services", () => ({ NeteaseServicesWiki: { id: mock.wiki } }));
vi.mock("@/wins/main/lib/handle", () => ({ default: { player: mock.player } }));
vi.mock("@/wins/main/hooks/use-shortcut-actions", () => ({
  useShortcutActions: () => ({ playToggle: mock.toggle })
}));
const receive = (msg: Message) => act(() => mock.listen.mock.calls.at(-1)![2](msg));
const state = (mini = 0, lyric = 0, tray = 0) => receive({ type: "state", mini, lyric, tray });
const packets = () => mock.send.mock.calls.flatMap(([, p]) => (typeof p === "string" ? [] : [p]));
const meta = (id = 18): Meta => ({
  track: { id, detail: { id }, name: "曲目", sourceID: 0, sourceName: "other" } as Meta["track"],
  playlistMarkId: "list",
  repeat: "off",
  mode: "normal",
  status: "paused",
  quality: "Hi-Res",
  shuffle: false,
  lyric: { rmExisted: false, tlExisted: false, noteExisted: false, data: [], tips: "纯音乐" },
  tlActive: false,
  noteActive: false,
  rmActive: false
});
beforeEach(() => {
  vi.clearAllMocks();
  mock.settings.preference.nativeDesktopLyrics = true;
  mock.settings.preference.nativeLyricInfoWhenLocked = true;
  mock.settings.preference.nativeLyricCurrentOnly = false;
  mock.send.mockReset();
  mock.wiki.mockImplementation(() => new Promise(() => {}));
  mock.showLyrics.mockResolvedValue(undefined);
  mock.queue.mockResolvedValue(undefined);
  localStorage.clear();
});
afterEach(() => localStorage.clear());
it("新用户默认开启原生辅助窗口", () => {
  expect(NeteaseSettings.default.preference.nativeWindows).toBe(true);
});

it("关闭原生辅助窗口或原生启动失败时都能打开网页歌词", async () => {
  await toggleDesktopLyrics(false, false);
  expect(mock.send).not.toHaveBeenCalled();
  mock.send.mockRejectedValueOnce(new Error("unavailable"));
  await toggleDesktopLyrics(true, false);
  expect(mock.showLyrics).toHaveBeenCalledTimes(2);
  mock.send.mockResolvedValueOnce(true);
  const first = toggleDesktopLyrics(true, false);
  expect(toggleDesktopLyrics(true, false)).toBe(first);
  await first;
  expect(mock.showLyrics).toHaveBeenCalledTimes(2);
});
it("只给已打开的窗口同步数据，只有桌面歌词才需要逐词内容，关闭后取消曲风查询", () => {
  const hook = renderHook(useNativePanels);
  const snapshot = meta();
  act(() => hook.result.current(snapshot));
  expect(mock.send).not.toHaveBeenCalled();
  expect(mock.wiki).not.toHaveBeenCalled();
  state(0, 0, 1);
  expect(packets()).toEqual([
    {
      panel: "tray",
      session: 1,
      data: { Settings: expect.objectContaining({ wave: true, fluid: true, speed: 1 }) }
    }
  ]);
  state(2, 0, 0);
  expect(mock.wiki).toHaveBeenCalledOnce();
  const signal = mock.wiki.mock.calls[0]![1] as AbortSignal;
  expect(packets().some((p) => "Lyrics" in p.data)).toBe(false);
  state(2, 3);
  expect(packets().filter((p) => "Lyrics" in p.data)).toEqual([
    {
      panel: "lyric",
      session: 3,
      trackID: 18,
      data: { Lyrics: expect.objectContaining({ lines: [], tips: "纯音乐" }) }
    }
  ]);
  mock.send.mockClear();
  act(() => hook.result.current({ ...snapshot, liked: true, status: "playing" }));
  expect(packets()).toEqual([]);
  state();
  expect(signal.aborted).toBe(true);
  act(() => hook.result.current(meta(22)));
  expect(packets()).toEqual([]);
  hook.unmount();
  expect(mock.listen.mock.results[0]!.value).toHaveBeenCalledOnce();
});
it("歌词设置与网页版共用，切歌后旧定位失效，成功定位恢复播放", () => {
  const hook = renderHook(useNativePanels);
  receive({ type: "color", value: 0x0033ff });
  receive({ type: "font", size: 26 });
  expect(localStorage.getItem("lyricWindowColor")).toBe("#0033FF");
  state(0, 9);
  expect(packets()[0]!.data).toEqual({
    Settings: expect.objectContaining({ font_size: 26, color: 0x0033ff })
  });
  receive({ type: "color", value: null });
  expect(localStorage.getItem("lyricWindowColor")).toBeNull();
  receive({ type: "jump", trackID: 17, timeMS: 480 });
  expect(mock.player.audio.seekExact).not.toHaveBeenCalled();
  receive({ type: "jump", trackID: 18, timeMS: 760 });
  expect(mock.player.audio.seekExact).toHaveBeenCalledWith(0.76);
  expect(mock.player.audio.play).toHaveBeenCalledOnce();
  receive({ type: "track", trackID: 18, action: "Roman" });
  expect(mock.dispatch).toHaveBeenCalledWith("toggle-lyric-version-rm");
  receive({ type: "action", action: "Queue" });
  expect(mock.queue).toHaveBeenCalledWith(true);
  receive({ type: "shortcut", index: 0 });
  expect(mock.toggle).toHaveBeenCalledOnce();
  hook.unmount();
});

it("原生迷你播放器的歌词按钮遵守独立的 Web 歌词偏好", async () => {
  const hook = renderHook(useNativePanels);
  state(5);
  mock.settings.preference.nativeDesktopLyrics = false;
  hook.rerender();
  receive({ type: "action", action: "Desktop" });
  expect(mock.showLyrics).toHaveBeenCalledOnce();
  expect(mock.send).not.toHaveBeenCalledWith("invoke_native_panel", "lyric");
  hook.unmount();
});
it("工具栏收起时展示歌曲信息默认开启，改动后推送到当前歌词窗口", () => {
  const hook = renderHook(useNativePanels);
  state(0, 9);
  expect(packets().at(-1)?.data).toEqual({
    Settings: expect.objectContaining({ show_locked_info: true })
  });
  mock.settings.preference.nativeLyricInfoWhenLocked = false;
  hook.rerender();
  expect(packets().at(-1)).toMatchObject({
    panel: "lyric",
    session: 9,
    data: { Settings: { show_locked_info: false } }
  });
  hook.unmount();
});

it("仅显示当前歌词默认关闭，切换后更新同一个原生歌词会话", () => {
  const hook = renderHook(useNativePanels);
  state(0, 11);
  for (const value of [false, true, false]) {
    mock.settings.preference.nativeLyricCurrentOnly = value;
    hook.rerender();
    expect(packets().at(-1)).toMatchObject({
      panel: "lyric",
      session: 11,
      data: { Settings: { current_only: value, show_locked_info: true } }
    });
  }
  hook.unmount();
});
