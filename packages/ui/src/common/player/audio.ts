import { clamp } from "lodash-es";
import { Log } from "@/common/lib/log";
import { NeteaseServicesAudio } from "@/common/netease/services";
import { NeteaseTrack, NeteaseLocalAudio, NeteaseNetworkAudio } from "@/common/netease/models";

export default class RendererPlayerAudio {
  readonly audio = new Audio();
  readonly outputTarget: RendererAudioOutputTarget = { audio: this.audio, context: null };
  readonly addEventListener = this.audio.addEventListener.bind(this.audio);
  readonly removeEventListener = this.audio.removeEventListener.bind(this.audio);
  private shouldPlay = false;
  private loadGeneration = 0;
  private pendingLoad?: { generation: number; signal?: AbortSignal };
  private readonly removeEvents: NormalFunc[] = [];
  private sourceRef: Nullable<MediaElementAudioSourceNode> = null;
  private analyserRef: Nullable<AnalyserNode> = null;
  private audioCtxRef: Nullable<AudioContext> = null;
  readonly progress = {
    trackID: undefined as Undefinable<number>,
    /** 单位: s */
    duration: 0,
    /** 单位: s */
    currentTime: 0,
    buffered: 0,
    volume: 0
  };

  get muted(): boolean {
    return this.audio.muted;
  }

  get instance(): HTMLAudioElement {
    return this.audio;
  }

  constructor() {
    this.removeEvents.push(this.bindProgressEvents(), this.bindErrorHandler());
    this.audio.crossOrigin = "anonymous";
  }

  mute(): void {
    this.audio.muted = true;
  }

  unmute(): void {
    this.audio.muted = false;
  }

  get volume(): number {
    return this.audio.volume;
  }

  set volume(value: number) {
    if (!Number.isFinite(value)) return;
    this.audio.volume = clamp(value, 0, 1);
    this.audio.volume > 0 && this.audio.muted && (this.audio.muted = false);
  }

  get currentTime(): number {
    return this.audio.currentTime;
  }

  set currentTime(timeOrPercent: number | `${number}%`) {
    if (typeof timeOrPercent === "number") {
      if (!Number.isFinite(timeOrPercent)) return;
      timeOrPercent = Math.floor(timeOrPercent);
      const clamped = clamp(
        timeOrPercent,
        0,
        this.audio.duration > 0 ? this.audio.duration : timeOrPercent
      );
      try {
        if (typeof this.audio.fastSeek === "function") {
          this.audio.fastSeek(clamped);
        } else {
          this.audio.currentTime = clamped;
        }
      } catch {
        this.audio.currentTime = clamped;
      }
    } else {
      const percent = Number(timeOrPercent.replace("%", ""));
      this.currentTime = Math.floor((percent / 100) * this.audio.duration);
    }
  }

  /** 逐词回听和横卷拖动需要保留小数秒。fastSeek 允许落在相邻的解码位置，不能用它定位词首。 */
  seekExact(seconds: number) {
    if (!Number.isFinite(seconds)) return;
    const duration = this.audio.duration;
    this.audio.currentTime = clamp(seconds, 0, duration > 0 ? duration : Infinity);
  }

  get paused(): boolean {
    return this.audio.paused;
  }

  play(): void {
    this.shouldPlay = true;
    if (this.pendingLoad && !this.pendingLoad.signal?.aborted) return;
    if (this.audio.paused && this.audio.src) {
      this.audio.play().catch((err) => {
        Log.error(err);
      });
    }
  }

  pause(): void {
    this.shouldPlay = false;
    !this.audio.paused && this.audio.pause();
  }

  private bindProgressEvents() {
    const handleTimeUpdate = () => (this.progress.currentTime = this.audio.currentTime);
    const handleDurationChange = () => (this.progress.duration = this.audio.duration);
    const handleVolumeChange = () => (this.progress.volume = this.audio.volume);
    const handleProgress = () => {
      if (this.audio.buffered.length > 0) {
        this.progress.buffered = this.audio.buffered.end(this.audio.buffered.length - 1);
      }
    };
    this.audio.addEventListener("timeupdate", handleTimeUpdate, { passive: true });
    this.audio.addEventListener("durationchange", handleDurationChange, { passive: true });
    this.audio.addEventListener("volumechange", handleVolumeChange, { passive: true });
    this.audio.addEventListener("progress", handleProgress, { passive: true });
    return () => {
      this.audio.removeEventListener("timeupdate", handleTimeUpdate);
      this.audio.removeEventListener("durationchange", handleDurationChange);
      this.audio.removeEventListener("volumechange", handleVolumeChange);
      this.audio.removeEventListener("progress", handleProgress);
    };
  }

  private errorID: Optional<number>;
  private errorCount = 0;
  private bindErrorHandler() {
    const errorHandler = async () => {
      const generation = this.loadGeneration;
      const track = this.loadedTrack;
      const source = this.loadedSource;
      if (this.pendingLoad) return;
      // 非 local 才尝试是否已经缓存（比如长时间暂停，播放链接已经失效，但是后台已经缓存）
      if (!track || !source || source.isLocal()) return;
      // 同一个 track 已经报错过，不再尝试
      if (this.errorID === track.id && this.errorCount > 0) return;
      this.errorID = track.id;
      this.errorCount += 1;

      const audio = await NeteaseServicesAudio.track(track);
      if (!audio || !audio.isLocal() || generation !== this.loadGeneration) return;

      queueMicrotask(() => {
        if (
          generation !== this.loadGeneration ||
          this.errorID !== this.loadedTrack?.id ||
          this.errorCount > 1
        )
          return;
        this.errorCount += 1;
        this.load(track, audio, this.shouldPlay, this.audio.currentTime || 0);
        Log.warn(`Retry load track ${track.id} from local cache`);
      });
    };
    this.audio.addEventListener("error", errorHandler, { passive: true });
    return () => {
      this.audio.removeEventListener("error", errorHandler);
    };
  }

  private loadedTrack: Optional<NeteaseTrack> = null;
  private loadedSource: Optional<NeteaseLocalAudio | NeteaseNetworkAudio> = null;
  async load(
    track: Optional<NeteaseTrack>,
    source: NeteaseLocalAudio | NeteaseNetworkAudio,
    play = this.shouldPlay,
    jump = 0,
    signal?: AbortSignal
  ): Promise<boolean> {
    if (signal?.aborted) return false;
    const generation = ++this.loadGeneration;
    this.pendingLoad = { generation, signal };
    this.pause();
    this.shouldPlay = play;

    let src = source.url;
    let blob: Nullable<Blob> = null;
    if (source.isLocal() && source.localURL) {
      blob = await fetch(source.localURL, { signal })
        .then((res) => (res.ok ? res.blob() : null))
        .catch(() => null);
    }
    if (generation !== this.loadGeneration || signal?.aborted) {
      if (this.pendingLoad?.generation === generation) this.pendingLoad = undefined;
      return false;
    }
    this.pendingLoad = undefined;
    if (blob) src = URL.createObjectURL(blob);
    this.loadedTrack = track;
    this.loadedSource = source;
    this.audio.src = src;
    this.audio.currentTime = jump;
    this.progress.trackID = track?.id;
    this.progress.currentTime = jump;
    this.audio.load();
    this.shouldPlay && this.play();
    return true;
  }

  get context() {
    // 一个audioRef，只能被一个 MediaElementAudioSourceNode 绑定一次
    if (this.sourceRef) {
      return {
        source: this.sourceRef,
        analyser: this.analyserRef!,
        ctx: this.audioCtxRef!
      };
    }
    const ctx = new AudioContext();
    const source = ctx.createMediaElementSource(this.instance);
    const analyser = ctx.createAnalyser();
    source.connect(analyser);
    analyser.connect(ctx.destination);
    this.sourceRef = source;
    this.analyserRef = analyser;
    this.audioCtxRef = ctx;
    this.outputTarget.context = ctx as RendererSinkableAudioContext;
    this.syncAudioContextSink();
    return {
      source,
      analyser,
      ctx
    };
  }

  static save(instance: RendererPlayerAudio) {
    return {
      src: instance.audio.src,
      volume: instance.volume,
      currentTime: instance.currentTime
    };
  }

  [Symbol.dispose]() {
    this.loadGeneration++;
    this.pendingLoad = undefined;
    this.removeEvents.forEach((fn) => fn());
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    this.audio.remove();
    this.analyserRef?.disconnect();
    this.sourceRef?.disconnect();
    this.audioCtxRef?.close().catch();
    this.sourceRef = null;
    this.analyserRef = null;
    this.audioCtxRef = null;
    this.outputTarget.context = null;
    this.removeEvents.length = 0;
  }

  /** 创建ctx时，同步 sinkId（如果有），空或默认时设置为 this.audio.sinkId */
  private syncAudioContextSink() {
    const context = this.outputTarget.context;
    if (!context?.setSinkId) return;
    const sinkId =
      this.outputTarget.sinkId && this.outputTarget.sinkId !== "default"
        ? this.outputTarget.sinkId
        : this.audio.sinkId;
    if (!sinkId) return;

    context.setSinkId(sinkId).catch((err) => {
      Log.warn("RendererPlayerAudio", "failed to sync AudioContext sink", err);
    });
  }
}
