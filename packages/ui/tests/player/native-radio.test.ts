import { act, renderHook } from "@testing-library/react";
import { useNativeRadio } from "@mahiru/ui/wins/main/hooks/use-native-radio";
import type { MessageData, NormalEventMaps } from "@mahiru/ipc/types";

type Meta = MessageData<"bus_deliver_track_meta">;
type Message = MessageData<"message_deliver_native_radio">;
type Payload = NormalEventMaps["event_native_radio_data"];
const mock = vi.hoisted(() => ({
  send: vi.fn<(name: string, payload: Payload) => void>(),
  listen: vi.fn<(name: string, from: string, receive: (message: Message) => void) => () => void>(
    () => vi.fn()
  ),
  settings: { shortcuts: {}, performance: { playerFluidSpeed: 1, usePlayerFluid: true } },
  player: {
    current: { track: { id: 18 } },
    paused: true,
    audio: { progress: { trackID: 18, duration: 32 }, seekExact: vi.fn(), play: vi.fn() }
  },
  get: vi.fn(),
  count: vi.fn(),
  dispatch: vi.fn(),
  toggle: vi.fn(),
  previous: vi.fn(),
  open: vi.fn(),
  deliver: vi.fn()
}));
vi.mock("@mahiru/ipc/renderer", () => ({
  RendererIPC: { NormalChannel: { send: mock.send }, MessageChannel: { listen: mock.listen } }
}));
vi.mock("@/common/store/settings", () => ({ useSettings: () => mock.settings }));
vi.mock("@/common/lib/format", () => ({
  RendererFormat: { quality: String, count: String, time: String }
}));
vi.mock("@/common/lib/window", () => ({
  RendererWindow: { comment: { reactReadyAwait: mock.open } }
}));
vi.mock("@/common/lib/bus", () => ({
  RendererIPCMessageBus: {
    playlistAction: { dispatch: mock.dispatch },
    comment: { deliver: mock.deliver }
  }
}));
vi.mock("@/common/netease/api", () => ({
  NeteaseAPITrack: { redCount: mock.count },
  NeteaseAPIComment: { get: mock.get }
}));
vi.mock("@/common/netease/models", () => ({
  NeteaseTrack: { fromObject: () => ({ splitTitle: () => ({ main: "主标题", sub: "副标题" }) }) },
  NeteaseSettings: { fluidSpeedMultiplier: () => 1 }
}));
vi.mock("@/wins/main/lib/handle", () => ({ default: { player: mock.player } }));
vi.mock("@/wins/main/hooks/use-shortcut-actions", () => ({
  useShortcutActions: () => ({ playToggle: mock.toggle, prevTrack: mock.previous })
}));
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
const receive = (message: Message) => act(() => mock.listen.mock.calls.at(-1)![2](message));
const state = (revision = 0, expanded = true, session = 1) =>
  receive({ type: "state", session, revision, expanded });
const packets = () => mock.send.mock.calls.map(([, payload]) => payload.data);
const tick = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(250);
  });
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mock.player.current.track.id = 18;
  mock.count.mockResolvedValue({ data: { count: 19 } });
  mock.get.mockResolvedValue({ data: { comments: [] } });
});
afterEach(() => vi.useRealTimers());
it("只在打开后同步，收藏或播放状态变化不重发整份歌词，关闭停止请求并取消监听", async () => {
  const hook = renderHook(useNativeRadio);
  const snapshot = meta();
  act(() => hook.result.current(snapshot));
  await tick();
  expect(mock.send).not.toHaveBeenCalled();
  expect(mock.get).not.toHaveBeenCalled();
  expect(mock.count).not.toHaveBeenCalled();
  state();
  await tick();
  expect(packets()).toContainEqual({ Lyrics: { tips: "纯音乐", lines: [] } });
  expect(packets()).toContainEqual({ Likes: "19" });
  expect(mock.get).toHaveBeenCalledWith(
    expect.objectContaining({ id: 18, cache: true, pageSize: 5 }),
    expect.any(AbortSignal)
  );
  mock.send.mockClear();
  act(() => hook.result.current({ ...snapshot, liked: true, status: "playing" }));
  await tick();
  expect(packets()).toEqual([{ Likes: "19" }]);
  state(1, false, 0);
  act(() => hook.result.current(meta(20)));
  await tick();
  expect(mock.count).toHaveBeenCalledTimes(2);
  expect(mock.get).toHaveBeenCalledOnce();
  hook.unmount();
  expect(mock.listen.mock.results[0]!.value).toHaveBeenCalledOnce();
});
it("切歌和折叠取消在途评论，失败可以重试，迟到结果不能覆盖重试后的评论", async () => {
  const hook = renderHook(useNativeRadio);
  const old = Promise.withResolvers<unknown>();
  const stale = Promise.withResolvers<unknown>();
  mock.get
    .mockReturnValueOnce(old.promise)
    .mockReturnValueOnce(stale.promise)
    .mockRejectedValueOnce(new Error("offline"));
  act(() => hook.result.current(meta()));
  state();
  await tick();
  act(() => hook.result.current(meta(22)));
  await tick();
  expect(mock.get.mock.calls[0]![1].aborted).toBe(true);
  state(1, false);
  await tick();
  expect(mock.get.mock.calls[1]![1].aborted).toBe(true);
  expect(mock.get).toHaveBeenCalledTimes(2);
  state(2);
  await tick();
  expect(packets()).toContainEqual({ Comments: { items: [], revision: 2, failed: true } });
  mock.get.mockResolvedValueOnce({
    data: { comments: [{ content: "新评论", user: { nickname: "甲" }, time: 12 }] }
  });
  state(3);
  await tick();
  await act(async () => {
    old.reject(new Error("late"));
    stale.resolve({ data: { comments: [] } });
  });
  expect(packets().filter((data) => "Comments" in data)).toEqual([
    { Comments: { items: [], revision: 2, failed: true } },
    {
      Comments: {
        items: [{ content: "新评论", author: "甲", caption: "12" }],
        revision: 3,
        failed: false
      }
    }
  ]);
  hook.unmount();
});
it("快捷键和曲目操作在主窗口执行，FM 禁止上一首，切歌后不执行旧请求", async () => {
  const hook = renderHook(useNativeRadio);
  act(() => hook.result.current({ ...meta(), mode: "fm" }));
  state();
  receive({ type: "shortcut", index: 0 });
  receive({ type: "shortcut", index: 1 });
  expect(mock.toggle).toHaveBeenCalledOnce();
  expect(mock.previous).not.toHaveBeenCalled();
  receive({ type: "jump", trackID: 17, timeMS: 15375 });
  expect(mock.player.audio.play).not.toHaveBeenCalled();
  receive({ type: "jump", trackID: 18, timeMS: 15375 });
  expect(mock.player.audio.seekExact).toHaveBeenCalledExactlyOnceWith(15.375);
  expect(mock.player.audio.play).toHaveBeenCalledOnce();
  receive({ type: "action", action: "dislike", trackID: 18 });
  expect(mock.dispatch).toHaveBeenCalledWith({ type: "fmModeDislike", trackID: 18 });
  act(() => hook.result.current({ ...meta(), mode: "intelligence" }));
  receive({ type: "action", action: "endIntelligence", trackID: 18 });
  expect(mock.dispatch).toHaveBeenCalledWith({ type: "intelligenceMode", value: false });
  const ready = Promise.withResolvers<void>();
  mock.open.mockReturnValue(ready.promise);
  receive({ type: "action", action: "comments", trackID: 18 });
  mock.player.current.track.id = 19;
  await act(async () => ready.resolve());
  expect(mock.deliver).not.toHaveBeenCalled();
  state(1, false, 0);
  receive({ type: "shortcut", index: 0 });
  expect(mock.toggle).toHaveBeenCalledOnce();
  hook.unmount();
});
