import { act, cleanup, waitFor, renderHook } from "@testing-library/react";
import { createPlayerAudio } from "@mahiru/ui/common/player/backend";
import { MpvAudio, MpvSpectrum } from "@mahiru/ui/common/player/mpv";
import { useAudioOutput } from "@mahiru/ui/common/hooks/use-audio-output";
import { useSpectrumHandle } from "@mahiru/ui/common/hooks/use-spectrum-handle";
import RendererPlayer from "@mahiru/ui/common/player/core";
import RendererPlayerAudio from "@mahiru/ui/common/player/audio";
import type { AudioState } from "@mahiru/player/api";

const send = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("@mahiru/ipc/renderer", () => ({
  RendererIPC: { NormalChannel: { send }, MessageChannel: { listen: vi.fn() } }
}));
vi.mock("@/common/lib/idle", () => ({ RendererIdle: { runAsync: vi.fn(), normal: vi.fn() } }));
vi.mock("@/common/netease/services", () => ({}));
vi.mock("@/common/netease/services/auth", () => ({ Status: {} }));
vi.mock("@/common/components/display/toast", () => ({ default: { show: vi.fn() } }));
vi.mock("@/common/lib/cache", () => ({ RendererCache: {} }));

const state: AudioState = {
  loadId: null,
  revision: 0,
  paused: true,
  status: "idle",
  currentTime: 0,
  duration: 0,
  buffered: 0,
  volume: 0.75,
  muted: false,
  speed: 1,
  seeking: false,
  output: "system",
  error: null
};
const credentials = { key: "test", port: 12345 };

class Socket {
  static OPEN = 1;
  static instances: Socket[] = [];
  readyState = Socket.OPEN;
  protocol = "aira-player-v1";
  close = vi.fn();
  send = vi.fn();
  onmessage?: (event: { data: string }) => void;
  constructor() {
    Socket.instances.push(this);
  }
  receive(message: unknown) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
}

beforeEach(() => {
  Socket.instances = [];
  vi.stubGlobal("WebSocket", Socket);
  send.mockReset().mockResolvedValue(credentials);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function connect() {
  const pending = createPlayerAudio();
  await Promise.resolve();
  const socket = Socket.instances[0]!;
  socket.receive({ type: "snapshot", state });
  const audio = await pending;
  if (!(audio instanceof MpvAudio)) throw new Error("未使用 mpv");
  return { audio, socket };
}

it("收到快照后才创建 Core，恢复存档复用同一条控制连接", async () => {
  const { audio, socket } = await connect();
  const original = new RendererPlayer();
  original.audio.volume = 0.25;
  const saved = RendererPlayer.save(original);
  const player = RendererPlayer.fromSave(saved, audio);
  expect(player.audio).toBe(audio);
  expect(player.audio.volume).toBe(0.25);
  expect(RendererPlayer.save(player).audio.volume).toBe(0.25);
  await Promise.resolve();
  expect(Socket.instances).toHaveLength(1);
  expect(JSON.parse(socket.send.mock.calls[0]![0])).toMatchObject({
    command: { method: "setVolume", volume: 0.25 }
  });
  player[Symbol.dispose]();
  expect(socket.close).toHaveBeenCalledOnce();
});

it("IPC 拒绝时使用原有 Web Audio，不创建控制连接", async () => {
  send.mockRejectedValueOnce(new Error("服务不可用"));
  const audio = await createPlayerAudio();
  expect(audio).toBeInstanceOf(RendererPlayerAudio);
  expect(audio.instance).toBeInstanceOf(HTMLAudioElement);
  expect(Socket.instances).toHaveLength(0);
});

it("收到无效的首包时关闭连接，不将半初始化的 mpv 交给 Core", async () => {
  const pending = createPlayerAudio();
  await Promise.resolve();
  const socket = Socket.instances[0]!;
  socket.receive({ type: "snapshot", state: null });
  expect(await pending).toBeInstanceOf(RendererPlayerAudio);
  expect(socket.close).toHaveBeenCalledOnce();
});

it("慢启动在 10 秒内收到首包仍使用 mpv", async () => {
  vi.useFakeTimers();
  const audio = createPlayerAudio();
  await vi.advanceTimersByTimeAsync(9_000);
  Socket.instances[0]!.receive({ type: "snapshot", state });
  const player = await audio;
  expect(player).toBeInstanceOf(MpvAudio);
  if (player instanceof MpvAudio) player.close();
});

it("初始化超时后迟到的 IPC 凭证不能再抢占控制权", async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<typeof credentials>();
  send.mockReturnValueOnce(pending.promise);
  const audio = createPlayerAudio();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await audio).toBeInstanceOf(RendererPlayerAudio);
  pending.resolve(credentials);
  await Promise.resolve();
  expect(Socket.instances).toHaveLength(0);
});

it("首包超时会关闭半开的连接并回退", async () => {
  vi.useFakeTimers();
  const audio = createPlayerAudio();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await audio).toBeInstanceOf(RendererPlayerAudio);
  const socket = Socket.instances[0]!;
  expect(socket.close).toHaveBeenCalledOnce();
  expect(socket.onmessage).toBeNull();
});

async function startClock() {
  const { audio, socket } = await connect();
  let now = 0;
  let revision = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const update = (currentTime: number, patch: Partial<AudioState> = {}) => {
    const next: AudioState = {
      ...state,
      loadId: "track",
      duration: 60,
      status: "playing",
      paused: false,
      currentTime,
      revision: ++revision,
      ...patch
    };
    socket.receive({ type: "change", change: { state: next, events: ["timeupdate"] } });
  };
  update(10);
  return {
    audio,
    update,
    advance: (ms: number) => {
      now += ms;
    }
  };
}

it("歌词逐帧取值平滑校准，不篡改原始样本或额外广播，丢包时停止外推", async () => {
  const { audio, update, advance } = await startClock();
  const onTime = vi.fn();
  audio.addEventListener("timeupdate", onTime);
  advance(100);
  expect(audio.instance.currentTime).toBeCloseTo(10.1);
  expect(audio.progress.currentTime).toBe(10);
  expect(onTime).not.toHaveBeenCalled();
  update(10.08);
  expect(audio.currentTime).toBeCloseTo(10.1);
  advance(100);
  expect(audio.currentTime).toBeCloseTo(10.19);
  update(10.08, { volume: 0.25 });
  advance(1000);
  expect(audio.currentTime).toBeCloseTo(10.43);
  expect(onTime).toHaveBeenCalledTimes(2);
  audio.close();
});

it("倍速、换歌和定位重置时钟，暂停、缓冲、拖动和曲尾不继续推进", async () => {
  const { audio, update, advance } = await startClock();
  update(20, { speed: 2 });
  advance(100);
  expect(audio.currentTime).toBeCloseTo(20.2);
  update(20.15, { loadId: "next" });
  expect(audio.currentTime).toBe(20.15);
  for (const patch of [
    { status: "waiting" },
    { paused: true },
    { seeking: true },
    { status: "ended" }
  ] as const) {
    update(12);
    advance(50);
    update(12.01, patch);
    advance(100);
    expect(audio.currentTime).toBe(12.01);
  }
  update(59.95);
  advance(100);
  expect(audio.currentTime).toBe(60);
  update(30);
  advance(50);
  audio.pause();
  advance(100);
  expect(audio.currentTime).toBeCloseTo(30.05);
  audio.close();
});

it("原生设备区分系统默认和指定设备，切换遭拒时保留之前的选择", async () => {
  const { audio, socket } = await connect();
  vi.spyOn(audio, "getOutputDevices").mockResolvedValue([
    { id: "coreaudio:usb", name: "USB", isDefault: true }
  ]);
  const { result } = renderHook(() => useAudioOutput(audio));
  await waitFor(() =>
    expect(result.current.views.map((v) => v.deviceId)).toEqual(["default", "coreaudio:usb"])
  );
  act(() => result.current.setDevice("coreaudio:usb"));
  await Promise.resolve();
  const { command, requestId } = JSON.parse(socket.send.mock.calls[0]![0]);
  expect(command).toEqual({ method: "setOutput", output: { device: "coreaudio:usb" } });
  await act(async () => socket.receive({ type: "error", requestId, message: "设备已移除" }));
  expect(audio.output).toBe("system");
  expect(result.current.selected).toBe("default");

  act(() => result.current.setDevice("coreaudio:usb"));
  await Promise.resolve();
  const confirmed = { ...state, revision: 1, output: { device: "coreaudio:usb" } };
  const next = JSON.parse(socket.send.mock.calls[1]![0]);
  await act(async () => {
    socket.receive({
      type: "reply",
      requestId: next.requestId,
      result: { kind: "state", value: confirmed }
    });
    socket.receive({ type: "change", change: { state: confirmed, events: ["outputchange"] } });
  });
  expect(result.current.selected).toBe("coreaudio:usb");
  act(() => result.current.setDevice("default"));
  await Promise.resolve();
  expect(JSON.parse(socket.send.mock.calls[2]![0]).command).toEqual({
    method: "setOutput",
    output: "system"
  });
  audio.close();
});

it("只在频谱可见时订阅，复用帧缓冲并拆分峰值，隐藏时释放 Observer", async () => {
  const subscribe = vi.spyOn(MpvSpectrum.prototype, "subscribe").mockResolvedValue({
    spectrum: null,
    waveform: false,
    pcm: false,
    state: false,
    events: false
  });
  const close = vi.spyOn(MpvSpectrum.prototype, "close");
  const { result, rerender } = renderHook(
    (numBands) => useSpectrumHandle(numBands > 0, { numBands, withPeaks: true, fpsLimit: 0 }),
    { initialProps: 0 }
  );
  expect(subscribe).not.toHaveBeenCalled();
  rerender(2);
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(subscribe).toHaveBeenCalledWith({
    spectrum: { numBands: 2, withPeaks: true, fftSize: 2048, fpsLimit: 120 }
  });
  const stream = subscribe.mock.instances[0];
  if (!(stream instanceof MpvSpectrum)) throw new Error("未创建频谱订阅");
  const data = result.current.spectrumData;
  stream.dispatchEvent(
    new CustomEvent("spectrum", { detail: { data: new Float32Array([1, 3, 2, 4]) } })
  );
  expect([...data.bands]).toEqual([1, 2]);
  expect([...data.peaks!]).toEqual([3, 4]);
  rerender(4);
  await waitFor(() => expect(result.current.isReady).toBe(true));
  expect(subscribe).toHaveBeenCalledTimes(2);
  expect(subscribe.mock.instances[1]).toBe(stream);
  expect(close).not.toHaveBeenCalled();
  expect(result.current.spectrumData.bands).toHaveLength(4);
  rerender(0);
  expect(close).toHaveBeenCalledOnce();
  expect(result.current.isReady).toBe(false);
  expect([...data.bands]).toEqual([0, 0]);
});
