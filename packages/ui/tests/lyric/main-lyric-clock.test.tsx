import { render, cleanup } from "@testing-library/react";
import Lyric from "@mahiru/ui/wins/main/pages/player/lyric";

const mocks = vi.hoisted(() => {
  const audio = new EventTarget() as EventTarget & { paused: boolean; currentTime: number };
  audio.currentTime = 0;
  audio.paused = false;
  return {
    audio,
    update: vi.fn(),
    setCurrentTime: vi.fn(),
    calcLayout: vi.fn()
  };
});

vi.mock("@/wins/main/lib/handle", () => ({
  default: {
    usePlayer: () => ({
      current: { track: { id: 1 }, lyric: null },
      audio: mocks.audio,
      paused: !mocks.audio.paused
    })
  }
}));
vi.mock("@/wins/main/hooks/use-player-view-visible", () => ({
  usePlayerViewVisible: () => true
}));
vi.mock("@/wins/main/hooks/use-page-jump", () => ({
  usePageJump: () => ({ jumpArtistPage: vi.fn() })
}));
vi.mock("@/common/hooks/use-tailwind-media-query", () => ({
  useTailwindMediaQuery: () => ({})
}));
vi.mock("@/common/store/settings", () => ({
  useSettings: () => ({ preference: { defaultUseDisplayWindow: false } })
}));
vi.mock("@/common/netease/services", () => ({
  NeteaseServicesLyric: { excludeExtraTTML: vi.fn() }
}));
vi.mock("@/common/components/display/toast", () => ({
  default: { show: vi.fn() }
}));
vi.mock("@/common/components/display/lyric", async () => {
  const React = await import("react");
  return {
    default: React.forwardRef(function FakeLyric(_props: unknown, ref: unknown) {
      React.useImperativeHandle(ref as React.Ref<unknown>, () => ({
        update: mocks.update,
        setCurrentTime: mocks.setCurrentTime,
        calcLayout: mocks.calcLayout
      }));
      return React.createElement("div");
    })
  };
});

let frames: Map<number, FrameRequestCallback>;
let nextFrameId: number;

/** 执行当前排队中的唯一一帧 */
function runFrame(time: number) {
  const entry = frames.entries().next();
  if (entry.done) return;
  const [id, callback] = entry.value;
  frames.delete(id);
  callback(time);
}

beforeEach(() => {
  mocks.update.mockClear();
  mocks.setCurrentTime.mockClear();
  mocks.audio.paused = false;
  mocks.audio.currentTime = 0;
  frames = new Map();
  nextFrameId = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    const id = ++nextFrameId;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("定位期间暂停后，恢复播放时歌词时钟继续推进", () => {
  const view = render(<Lyric />);

  // 挂载时同步一次，并启动帧循环
  expect(mocks.update).toHaveBeenCalledOnce();
  expect(frames.size).toBe(1);
  runFrame(0);
  expect(mocks.update).toHaveBeenCalledTimes(2);
  expect(frames.size).toBe(1);

  // 拖动进度条：transport 进入 seeking，paused 变 true，循环必须真正停下
  mocks.audio.paused = true;
  runFrame(16);
  expect(frames.size).toBe(0);
  const updatesBeforeResume = mocks.update.mock.calls.length;

  // 定位完成回到 playing，播放事件要把循环重新拉起来
  mocks.audio.paused = false;
  mocks.audio.dispatchEvent(new Event("play"));
  expect(frames.size).toBe(1);

  runFrame(32);
  expect(mocks.update.mock.calls.length).toBe(updatesBeforeResume + 1);

  view.unmount();
});

it("暂停时拖动进度条也会立即把歌词时间对齐到新位置", () => {
  mocks.audio.paused = true;
  render(<Lyric />);
  mocks.setCurrentTime.mockClear();

  mocks.audio.currentTime = 42;
  mocks.audio.dispatchEvent(new Event("seeked"));

  expect(mocks.setCurrentTime).toHaveBeenCalledExactlyOnceWith(42_000);
  // 挂载时一次 + seeked 后一次
  expect(mocks.update).toHaveBeenCalledTimes(2);
});
