import { renderHook } from "@testing-library/react";
import { RendererIdle } from "@mahiru/ui/common/lib/idle";
import { RendererLyricConstants } from "@mahiru/ui/common/constants/lyric";
import { type NeteaseTrack, NeteaseTrackRecord } from "@mahiru/ui/common/netease/models";
import { NeteaseServicesImage, NeteaseServicesLyric } from "@mahiru/ui/common/netease/services";
import { useStableLyricInstanceFromBus } from "@mahiru/ui/common/hooks/use-stable-lyric-instance-from-bus";
import RendererPlayer from "@mahiru/ui/common/player/core";
import RendererPlayerPlaylist from "@mahiru/ui/common/player/playlist";

vi.mock("@/common/lib/cache", () => ({ RendererCache: {} }));
vi.mock("@/common/lib/log", () => ({ Log: { error: vi.fn(), info: vi.fn() } }));
vi.mock("@/common/store/user", () => ({ userStoreSnapshot: () => ({ _user: null }) }));
vi.mock("@/common/store/settings", () => ({
  settingsStoreSnapshot: () => ({ _settings: { trackQuality: {} } })
}));
vi.mock("@/common/components/display/toast", () => ({ default: { show: vi.fn() } }));
vi.mock("@/common/netease/services/auth", () => ({ Status: {} }));
vi.mock("@/common/netease/services", () => ({
  NeteaseServicesAuth: {},
  NeteaseServicesAudio: { track: () => new Promise(() => {}) },
  NeteaseServicesImage: { local: vi.fn() },
  NeteaseServicesLyric: { track: vi.fn() }
}));
vi.mock("@/common/player/audio", () => ({
  default: class extends EventTarget {
    pause() {}
    [Symbol.dispose]() {}
  }
}));
vi.mock("@/common/player/history", () => ({
  default: class {
    [Symbol.dispose]() {}
  }
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("快切时只加载最后一首的资源，无音频事件时也会通知加载和失败状态", async () => {
  vi.useFakeTimers();
  const tasks: IdleRequestCallback[] = [];
  vi.spyOn(RendererIdle, "normal").mockImplementation((callback) => tasks.push(callback));
  vi.mocked(NeteaseServicesLyric.track).mockRejectedValue(new Error("offline"));
  vi.mocked(NeteaseServicesImage.local).mockRejectedValue(new Error("offline"));
  const tracks = [1, 2, 3].map(
    (id) =>
      new NeteaseTrackRecord({
        sourceID: 1,
        sourceName: "playlist",
        detail: { id, playable: () => ({ playable: true }) } as unknown as NeteaseTrack
      })
  );
  const playlist = new RendererPlayerPlaylist({ playlist: tracks, position: 0, repeat: "all" });
  const player = new RendererPlayer({ playlist });
  player.current.track = tracks[0]!;
  player.current.lyric = RendererLyricConstants.loadErrorLyric;
  player.current.cover = { id: 1 } as never;
  const snapshots: unknown[] = [];
  player.addListener(({ current }) =>
    snapshots.push([current.track?.id, current.lyric?.data[0]?.words[0]?.word, current.cover])
  );
  playlist.next();
  await vi.advanceTimersByTimeAsync(100);
  playlist.next();
  await vi.advanceTimersByTimeAsync(400);
  expect(snapshots.at(-1)).toEqual([3, "歌词加载中...", null]);
  for (const run of tasks) run({ didTimeout: true, timeRemaining: () => 0 });
  await vi.advanceTimersByTimeAsync(200);
  expect(NeteaseServicesLyric.track).toHaveBeenCalledOnce();
  expect(NeteaseServicesImage.local).toHaveBeenCalledOnce();
  expect(snapshots.at(-1)).toEqual([3, "歌词加载失败", null]);
  player[Symbol.dispose]();
});

it("辅助窗口能区分占位状态，清空后可重新显示相同歌词", () => {
  const loading = RendererLyricConstants.loadingLyric;
  const failed = RendererLyricConstants.loadErrorLyric;
  const hook = renderHook((lyric: null | typeof loading) => useStableLyricInstanceFromBus(lyric), {
    initialProps: loading as null | typeof loading
  });
  expect(hook.result.current).toEqual(loading);
  hook.rerender(failed);
  expect(hook.result.current).toEqual(failed);
  hook.rerender(null);
  expect(hook.result.current).toBeNull();
  hook.rerender(failed);
  expect(hook.result.current).toEqual(failed);
  hook.unmount();
});
