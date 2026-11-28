import type { PlayerState, PlayerCommand } from "@mahiru/player/browser";

export default class RendererPlayerAudio extends EventTarget {
  private state?: PlayerState;
  private updatedAt = 0;
  readonly progress = {
    trackID: undefined as number | undefined,
    currentTime: 0,
    duration: 0,
    buffered: 0,
    volume: 0.5
  };

  constructor(private readonly send: (command: PlayerCommand) => void) {
    super();
  }

  get volume() {
    return this.state?.volume ?? 0.5;
  }
  set volume(value: number) {
    if (Number.isFinite(value))
      this.send({ type: "volume", volume: Math.min(1, Math.max(0, value)) });
  }
  get muted() {
    return this.state?.muted ?? false;
  }
  get duration() {
    return this.progress.duration;
  }
  get playbackRate() {
    return 1;
  }
  get paused() {
    return this.state?.transport.status !== "playing";
  }
  get seekable() {
    return this.state?.transport.seekable ?? false;
  }

  get currentTime(): number {
    const position = this.progress.currentTime;
    if (this.paused) return position;
    const estimate = Math.min(0.12, Math.max(0, performance.now() - this.updatedAt) / 1000);
    return Math.min(this.duration || Infinity, position + estimate);
  }

  set currentTime(value: number | `${number}%`) {
    this.seek(value);
  }

  seek(value: number | `${number}%`, play = false) {
    const seconds =
      typeof value === "number" ? value : (Number.parseFloat(value) * this.duration) / 100;
    if (!Number.isFinite(seconds)) return;
    const positionMs = Math.round(Math.max(0, Math.min(seconds, this.duration || Infinity)) * 1000);
    this.send({ type: "seek", positionMs, sessionId: this.state?.transport.sessionId, play });
  }

  play() {
    this.send({ type: "play" });
  }
  pause() {
    this.send({ type: "pause" });
  }
  toggle() {
    this.send({ type: "toggle" });
  }
  stop() {
    this.send({ type: "stop" });
  }
  mute() {
    this.send({ type: "mute", muted: true });
  }
  unmute() {
    this.send({ type: "mute", muted: false });
  }

  apply(state: PlayerState, reset: boolean) {
    const previous = this.state;
    this.state = state;
    const { current, transport } = state;
    const old = previous?.transport;
    const id = current?.trackId;
    const trackChanged = previous?.current?.trackId !== id || previous?.userId !== state.userId;
    const duration = transport.durationMs ?? current?.summary?.durationMs ?? 0;
    const position = transport.positionMs;
    // cached：音频来自本地缓存，整段都可播放；否则按网络预读的字节进度换算
    const buffered = transport.cached
      ? duration
      : transport.bufferedMs === 0
        ? 0
        : Math.min(duration || Infinity, position + transport.bufferedMs);
    const progressChanged =
      !old || old.positionMs !== position || old.status !== transport.status || trackChanged;
    const durationChanged = this.progress.duration !== duration / 1000;
    const bufferChanged = this.progress.buffered !== buffered / 1000;
    this.progress.trackID = id;
    this.progress.currentTime = position / 1000;
    this.progress.duration = duration / 1000;
    this.progress.buffered = buffered / 1000;
    this.progress.volume = this.volume;
    if (progressChanged) this.updatedAt = performance.now();

    // 所有字段更新后再发事件，监听器可以在同一个回调中读取完整的新状态。
    const emit = (event: string) => this.dispatchEvent(new Event(event));
    if (
      !reset &&
      transport.endedSessionId !== old?.endedSessionId &&
      transport.endedSessionId !== null
    )
      emit("ended");
    if (trackChanged || (transport.status === "loading" && old?.status !== "loading"))
      emit("loadstart");
    if (durationChanged) emit("durationchange");
    if (bufferChanged) emit("progress");
    if (!previous || this.volume !== previous.volume || this.muted !== previous.muted)
      emit("volumechange");
    if (!reset && old?.seekVersion !== transport.seekVersion) emit("seeked");
    if (old?.status !== transport.status) {
      switch (transport.status) {
        case "playing":
          emit("play");
          emit("playing");
          break;
        case "ready":
          emit("loadeddata");
          emit("canplay");
          break;
        case "paused":
        case "ended":
        case "idle":
          emit("pause");
          break;
        case "buffering":
          emit("waiting");
          break;
        case "error":
          emit("error");
          break;
        case "seeking":
          emit("seeking");
          break;
      }
    }
    if (progressChanged || durationChanged || bufferChanged) emit("timeupdate");
  }
}
