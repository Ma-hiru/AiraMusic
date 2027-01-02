import { MpvSocket, type SubscriptionInput } from "@/common/lib/ws";
import type { AudioEvent, AudioState, AudioOutput, AudioCommand } from "@mahiru/player/api";

/** URI 和业务曲目 ID 只保存在控制窗口，Rust 仅回传本次加载的 loadId。 */
type LocalSource = { src: string; loadId: string; trackID?: number; signal?: AbortSignal };

type AudioPatch = Partial<AudioState> & { source?: LocalSource };

/**
 * 基于 MpvSocket 的音频控制器
 *
 * - 提供与 RendererPlayerAudio 一致的同步读写方式
 * - 控制方法不阻塞渲染线程，
 * - 命令被拒绝时回滚本地值并派发 commanderror，解码失败则由 mpv 派发 error
 * - 频谱由 MpvSpectrum 直接订阅，不创建 HTMLAudioElement 或 AudioContext
 */
export class MpvAudio extends MpvSocket {
  readonly progress = {
    trackID: undefined as number | undefined,
    duration: 0,
    currentTime: 0,
    buffered: 0,
    volume: 1
  };

  private shouldPlay = false;
  private confirmed?: AudioState;
  private source?: LocalSource;
  private view: AudioPatch = {};
  private readonly edits = new Set<AudioPatch>();
  private clock?: { at: number; speed: number; seconds: number; correction: number };

  get instance() {
    return this;
  }

  get src() {
    return this.view.source?.src ?? "";
  }

  get paused() {
    return this.view.paused ?? true;
  }

  get ended() {
    return this.view.status === "ended";
  }

  get seeking() {
    return this.view.seeking ?? false;
  }

  get duration() {
    return this.progress.duration;
  }

  get muted() {
    return this.view.muted ?? false;
  }

  set muted(muted: boolean) {
    this.submit({ method: "setMuted", muted }, { muted });
  }

  mute() {
    this.muted = true;
  }

  unmute() {
    this.muted = false;
  }

  get volume() {
    return this.progress.volume;
  }

  set volume(value: number) {
    if (!Number.isFinite(value)) return;
    const volume = Math.max(0, Math.min(1, value));
    this.submit(
      { method: "setVolume", volume },
      volume > 0 ? { volume, muted: false } : { volume }
    );
  }

  /** mpv 的 time-pos 通常每 100ms 左右才更新一次。逐字歌词和拖动控件
   * 每帧读取时用单调时钟补齐间隔，progress 仍保存原始进度，不额外广播帧事件。
   */
  get currentTime(): number {
    if (!this.clock) return this.progress.currentTime;
    return this.clockTime(performance.now());
  }

  private clockTime(now: number) {
    const { at, speed, seconds, correction } = this.clock!;
    // 长时间没有新样本时冻结，防止缓冲、系统休眠或连接异常导致歌词不断向前跑。
    const elapsed = Math.max(0, Math.min((now - at) / 1000, 0.35));
    const position = seconds + elapsed * speed + correction * Math.min(1, elapsed / 0.2);
    return Math.min(position, this.duration || Infinity);
  }

  private syncClock(view: AudioPatch) {
    if (view.paused || view.seeking || view.status !== "playing" || view.currentTime == null) {
      this.clock = undefined;
      return;
    }
    const sameSource = this.view.loadId === view.loadId;
    const speed = view.speed ?? 1;
    // 音量、设备等回执经常带着重复时间，不能把这些消息当成新的定位样本。
    if (
      this.clock &&
      sameSource &&
      this.view.currentTime === view.currentTime &&
      this.clock.speed === speed
    )
      return;

    const now = performance.now();
    const previous = this.clock && sameSource ? this.clockTime(now) : view.currentTime;
    const delta = view.currentTime - previous;
    // 小幅收包抖动在接下来的 200ms 内平滑校准，避免逐字高亮回跳。
    // 切歌、定位和明显的时间跳变直接跟随 mpv，不把上一段时钟延续到新位置。
    const smooth = Math.abs(delta) < 0.12 * speed;
    this.clock = {
      at: now,
      speed,
      seconds: smooth ? previous : view.currentTime,
      correction: smooth ? delta : 0
    };
  }

  set currentTime(value: number | `${number}%`) {
    const seconds =
      typeof value === "number" ? value : (Number(value.slice(0, -1)) / 100) * this.duration;
    this.seekExact(Math.floor(seconds));
  }

  get playbackRate() {
    return this.view.speed ?? 1;
  }

  set playbackRate(speed: number) {
    if (Number.isFinite(speed) && speed > 0) this.submit({ method: "setSpeed", speed }, { speed });
  }

  get output() {
    return this.view.output ?? "system";
  }

  setOutput(output: AudioOutput) {
    this.submit({ method: "setOutput", output }, { output });
  }

  constructor() {
    super("controller");
    this.on("snapshot", (state) => this.sync(state));
    this.on("change", ({ state }) => this.sync(state));
    this.on("disconnect", () => this.reset());
  }

  /** 逐词定位保留小数秒。普通进度条通过 currentTime 写入整秒。 */
  seekExact(seconds: number) {
    if (!Number.isFinite(seconds) || !this.view.loadId) return;
    seconds = Math.max(0, Math.min(seconds, this.duration || Infinity));
    this.submit({ method: "seek", seconds }, { currentTime: seconds, seeking: true }, true);
  }

  play() {
    this.shouldPlay = true;
    if (this.view.loadId) this.submit({ method: "play" }, { paused: false }, true);
  }

  pause() {
    this.shouldPlay = false;
    if (this.view.loadId)
      this.submit({ method: "pause" }, { paused: true, currentTime: this.currentTime }, true);
  }

  stop() {
    this.shouldPlay = false;
    this.submit(
      { method: "stop" },
      {
        loadId: null,
        source: undefined,
        status: "idle",
        paused: true,
        currentTime: 0,
        duration: 0,
        buffered: 0,
        seeking: false
      }
    );
  }

  /** 返回 true 只表示已受理，实际可播放以 loadeddata / playing 为准。 */
  load(
    track: Optional<{ readonly id: number }>,
    source: { readonly src: string },
    play = this.shouldPlay,
    jump = 0,
    signal?: AbortSignal
  ): boolean {
    if (signal?.aborted || !Number.isFinite(jump)) return false;
    const uri = source.src;
    // blob URL 只在渲染进程有效。其余音源遵循 Rust 的文件路径和协议限制。
    if (!uri || /[\0\r\n]/.test(uri)) return false;
    const absolutePath =
      uri.startsWith("/") || /^[A-Za-z]:[\\/]/.test(uri) || uri.startsWith("\\\\");
    if (!absolutePath && !/^(?:https?|file):\/\/.+/.test(uri)) return false;
    const loadId = crypto.randomUUID();
    const startTime = Math.max(0, jump);
    this.shouldPlay = play;
    this.submit(
      { method: "load", uri, autoplay: play, startTime, loadId },
      {
        loadId,
        source: { loadId, src: uri, trackID: track?.id, signal },
        status: "loading",
        paused: !play,
        currentTime: startTime,
        duration: 0,
        buffered: 0,
        seeking: false
      },
      true
    );
    return true;
  }

  /** 设备由本机音频后端实时枚举，不能使用 Chromium 的 sinkId。 */
  async getOutputDevices() {
    const reply = await this.request({ type: "command", command: { method: "getOutputDevices" } });
    if (reply?.type !== "reply" || reply.result.kind !== "devices")
      throw new Error("输出设备回执无效");
    return reply.result.value;
  }

  static save(instance: MpvAudio) {
    // 缓存 key 仅在本次应用生命周期内有效，恢复播放时由原有流程更新。
    const src = instance.src.startsWith("/cache/api/read?") ? "" : instance.src;
    return { src, volume: instance.volume, currentTime: instance.currentTime };
  }

  /**
   * 进度对象会被外部长期引用。回执可能先于同版本的 change 抵达，二者都能更新
   * 读数，但只有 change 派发媒体事件。未确认的操作按调用顺序覆盖快照，
   * 防止首包或前一次调音量的回执冲掉用户刚写入的值。
   */
  private sync(state?: AudioState) {
    if (state && (!this.confirmed || state.revision >= this.confirmed.revision)) {
      this.confirmed = state;
      if (this.source?.loadId !== state.loadId) this.source = undefined;
    }
    const view: AudioPatch = { ...this.confirmed, source: this.source };
    for (const edit of this.edits) Object.assign(view, edit);
    this.syncClock(view);
    this.view = view;
    this.progress.trackID = view.source?.trackID;
    this.progress.duration = view.duration ?? 0;
    this.progress.currentTime = view.currentTime ?? 0;
    this.progress.buffered = view.buffered ?? 0;
    this.progress.volume = view.volume ?? 1;
  }

  protected override acceptsEvent(event: AudioEvent, state: AudioState) {
    // 设备、音量和倍速属于播放器，换歌时仍要通知监听者。
    return (
      state.loadId === this.view.loadId ||
      event === "volumechange" ||
      event === "ratechange" ||
      event === "outputchange"
    );
  }

  private submit(command: AudioCommand, edit: AudioPatch, scoped = false) {
    this.edits.add(edit);
    this.sync();
    const loadId = this.view.loadId;
    const source = this.view.source;
    // 连接可能还在等待 IPC。此时被取消或替换的 load 及其 seek/play 都不能发给旧音源。
    // 一旦 load 发出，后续取消只针对调用方的其他工作，不中断已在播放的曲目。
    void this.request(() => {
      if (scoped && (loadId !== this.view.loadId || source?.signal?.aborted)) return;
      // 本地代理的证书仅在 Electron 内受信任。握手完成后才能取到本次启动的
      // Store 端口，固定回环主机和读取路径，避免将缓存密钥带到其他地址。
      if (command.method === "load" && command.uri.startsWith("/cache/api/read?")) {
        if (!this.storePort) throw new Error("缓存服务未运行");
        command.uri = `http://127.0.0.1:${this.storePort}${command.uri.slice("/cache".length)}`;
      }
      if (edit.source) edit.source.signal = undefined;
      return { type: "command", command };
    }).then(
      (reply) => {
        if (!this.edits.delete(edit)) return;
        if (reply?.type === "reply" && reply.result.kind === "state") {
          if (edit.source) this.source = edit.source;
          this.sync(reply.result.value);
        } else this.sync();
      },
      (error: Error) => {
        if (!this.edits.delete(edit)) return;
        this.sync();
        this.emit("commanderror", Object.assign(error, { method: command.method }));
      }
    );
  }

  private reset() {
    this.edits.clear();
    this.confirmed = undefined;
    this.source = undefined;
    this.shouldPlay = false;
    this.sync();
  }

  override close() {
    super.close();
    this.reset();
  }
}

/**
 * 基于 MpvSocket 的频谱订阅器
 *
 * - 只读窗口各自持有实例，订阅互不覆盖
 * - 先用 on("spectrum", ...) 注册，再调用 subscribe
 * */
export class MpvSpectrum extends MpvSocket {
  constructor() {
    super("observer");
  }

  /** 完整替换此连接的订阅。省略参数时使用 Rust 默认频谱配置，传 { pcm: true } 可只取 PCM。 */
  async subscribe(options: SubscriptionInput = { spectrum: {} }) {
    const reply = await this.request({
      type: "subscribe",
      subscriptions: { state: false, events: false, ...options }
    });
    if (reply?.type !== "subscribed") throw new Error("播放器订阅回执无效");
    return reply.subscriptions;
  }

  unsubscribe() {
    return this.subscribe({});
  }
}
