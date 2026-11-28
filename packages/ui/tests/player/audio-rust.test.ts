import RendererPlayerAudio from "@mahiru/ui/common/player/audio_rust";
import type { PlayerState } from "@mahiru/player/browser";

const state: PlayerState = {
  queue: {
    entries: [],
    order: [],
    current: null,
    repeat: "off",
    shuffle: false,
    markId: "",
    version: 0
  },
  history: { list: [] },
  transport: {
    status: "paused",
    sessionId: 7,
    positionMs: 12_500,
    durationMs: 50_000,
    bufferedMs: 500,
    playedMs: 7_000,
    seekable: true,
    cached: false,
    error: null,
    seekVersion: 0,
    endedSessionId: null
  },
  current: { trackId: 42, origin: { kind: "album", sourceId: 12 } },
  quality: "320K",
  preference: "320K",
  volume: 0.6,
  muted: false,
  deviceId: null,
  userId: 0,
  mode: "normal",
  colors: null,
  lyric: null
};

it("updates all synchronous playback fields before events and honors once and abort", () => {
  const send = vi.fn();
  const audio = new RendererPlayerAudio(send);
  const seek = vi.fn(() => [audio.currentTime, audio.progress.trackID, audio.volume]);
  const aborted = vi.fn();
  const controller = new AbortController();
  audio.addEventListener("seeked", seek, { once: true });
  audio.addEventListener("seeked", aborted, { signal: controller.signal });
  controller.abort();
  audio.apply(state, true);
  expect(seek).not.toHaveBeenCalled();
  audio.apply(
    {
      ...state,
      volume: 0.25,
      transport: { ...state.transport, positionMs: 25_000, seekVersion: 1 }
    },
    false
  );
  audio.apply({ ...state, transport: { ...state.transport, seekVersion: 2 } }, false);
  expect(seek).toHaveBeenCalledOnce();
  expect(seek.mock.results[0]?.value).toEqual([25, 42, 0.25]);
  expect(aborted).not.toHaveBeenCalled();
});

it("sends an absolute seek for the current session and leaves synchronous state authoritative", () => {
  const send = vi.fn();
  const audio = new RendererPlayerAudio(send);
  audio.apply(state, true);
  audio.currentTime = "75%";
  expect(send).toHaveBeenCalledExactlyOnceWith({
    type: "seek",
    positionMs: 37_500,
    sessionId: 7,
    play: false
  });
  expect(audio.currentTime).toBe(12.5);
});

it("cached 音源展示整段缓冲，在线音源按预读时长换算", () => {
  const audio = new RendererPlayerAudio(vi.fn());
  audio.apply(state, true);
  // position 12.5s + bufferedMs 0.5s
  expect(audio.progress.buffered).toBe(13);

  audio.apply({ ...state, transport: { ...state.transport, cached: true } }, false);
  // 本地缓存整段可用
  expect(audio.progress.buffered).toBe(50);
});
