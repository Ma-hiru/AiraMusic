import { RendererIPC } from "@mahiru/ipc/renderer";
import {
  type Message,
  type Request,
  type AudioEvent,
  type AudioState,
  type ClientRole,
  type AudioChange,
  type BinaryFrame,
  type AudioCommand,
  type BinaryFormat,
  type Subscriptions,
  playerSocketOptions,
  type SpectrumOptions
} from "@mahiru/player/api";

export type Reply = Extract<Message, { type: "reply" | "subscribed" }>;

export type PlayerEvents = Record<AudioEvent, AudioState> & {
  [Frame in BinaryFrame as Frame["type"]]: Frame;
} & {
  disconnect: Error;
  change: AudioChange;
  snapshot: AudioState;
  commanderror: Error & { method: AudioCommand["method"] };
};

// serde 会补齐省略的字段。保持 ts-rs 的字段名和类型，不在前端复制一份 Rust 默认值。
export type SubscriptionInput = Partial<Omit<Subscriptions, "spectrum">> & {
  spectrum?: null | Partial<SpectrumOptions>;
};

export type Outgoing =
  | { type: "subscribe"; subscriptions: SubscriptionInput }
  | Omit<Extract<Request, { type: "command" }>, "requestId">;

/**
 * 一个实例拥有一条 WS
 *
 * - 构造时不占用连接，首次 connect、命令或订阅时才通过 IPC 取凭证
 * - 断开时拒绝全部未完成的操作
 * - 下一次调用重新握手，不自动重放可能已经生效的播放命令
 */
export abstract class MpvSocket extends EventTarget {
  protected storePort?: number;
  private socket?: WebSocket;
  private ready?: PromiseWithResolvers<void>;
  private current: null | AudioState = null;
  private format?: BinaryFormat;
  private serial = 0;
  private readonly pending = new Map<string, PromiseWithResolvers<Reply>>();

  get state(): Nullable<Readonly<AudioState>> {
    return this.current;
  }

  get connected() {
    return this.current !== null && this.socket?.readyState === WebSocket.OPEN;
  }

  protected constructor(private readonly role: ClientRole) {
    super();
  }

  private async open(ready: PromiseWithResolvers<void>) {
    const credentials = await RendererIPC.NormalChannel.send("invoke_player_connection", this.role);
    // 窗口可能在等待 IPC 时关闭或重新建连，迟到的凭证不能启动另一条连接。
    if (this.ready !== ready) return;

    this.storePort = credentials.storePort;
    const { endpoint, protocols } = playerSocketOptions(credentials, this.role);

    const ws = new WebSocket(endpoint, protocols);
    this.socket = ws;
    ws.binaryType = "arraybuffer";
    ws.onopen = () => {
      if (ws.protocol !== protocols[0]) this.disconnect(new Error("播放器协议不匹配"));
    };
    ws.onerror = () => this.disconnect(new Error("播放器 WebSocket 连接失败"));
    ws.onclose = (event) => this.disconnect(new Error(`播放器连接已断开 (${event.code})`));
    ws.onmessage = ({ data }) => {
      try {
        if (typeof data === "string") this.receive(JSON.parse(data));
        else if (this.format && data instanceof ArrayBuffer) {
          const frame = MpvSocket.decodeFrame(data, this.format);
          this.emit(frame.type, frame);
        } else throw new Error("收到未协商的采样帧");
      } catch {
        // 不把消息原文或握手凭证带入异常日志。
        this.disconnect(new Error("播放器响应格式无效"));
      }
    };
  }
  private receive(message: Message) {
    if (!this.current && message.type !== "snapshot") throw new Error("缺少播放器首包");
    switch (message.type) {
      case "snapshot":
        if (!Number.isSafeInteger(message.state?.revision)) throw new Error("无效的播放器快照");
        this.current = message.state;
        this.ready!.resolve();
        this.emit("snapshot", message.state);
        break;
      case "change": {
        // reply 和 change 可能携带同一 revision。只有状态流推进版本，
        // 先更新快照，再按 Rust 的事件顺序派发，避免漏掉 seeked、ended 等事件。
        const { state, events } = message.change;
        if (state.revision <= this.current!.revision) return;
        this.current = state;
        this.emit("change", message.change);
        for (const event of events) {
          // 监听器内也可能立即换歌，不能把本批余下的 ended/error 交给下一首。
          if (this.current !== state) break;
          if (this.acceptsEvent?.(event, state) !== false) this.emit(event, state);
        }
        break;
      }
      case "subscribed": {
        const format = message.format;
        if (format.version !== 1 || format.headerBytes !== 16 || format.pcmHeaderBytes !== 24)
          throw new Error("不支持的采样格式");
        this.format = format;
        this.pending.get(message.requestId)?.resolve(message);
        break;
      }
      case "reply":
        this.pending.get(message.requestId)?.resolve(message);
        break;
      case "error":
        if (message.requestId === null) this.disconnect(new Error(message.message));
        else this.pending.get(message.requestId)?.reject(new Error(message.message));
        break;
      default:
        throw new Error("未知的播放器消息");
    }
  }
  private disconnect(error?: Error) {
    if (!this.ready) return;
    const reason = error ?? new Error("播放器连接已关闭");
    this.ready.reject(reason);
    this.ready = undefined;
    this.current = null;
    this.format = undefined;
    this.storePort = undefined;
    for (const pending of this.pending.values()) pending.reject(reason);
    this.pending.clear();
    const ws = this.socket;
    this.socket = undefined;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      ws.close();
    }
    if (error) this.emit("disconnect", error);
  }
  /** 建连完成以收到首包快照为准。并发调用共享同一次 IPC 和握手。 */
  connect(timeoutMs = 20_000): Promise<void> {
    if (this.ready) return this.ready.promise;
    const ready = Promise.withResolvers<void>();
    this.ready = ready;

    const timer = setTimeout(() => {
      if (this.ready !== ready) return;
      const stage = !this.socket
        ? "IPC 凭证"
        : this.socket.readyState === WebSocket.OPEN
          ? "首包快照"
          : "WebSocket 握手";
      this.disconnect(new Error(`播放器等待${stage}超时（${timeoutMs} ms）`));
    }, timeoutMs);
    const clear = () => clearTimeout(timer);
    void ready.promise.then(clear, clear);

    void this.open(ready).catch((error: unknown) => {
      if (this.ready === ready)
        this.disconnect(error instanceof Error ? error : new Error("播放器连接失败"));
    });

    return ready.promise;
  }

  /** 返回解绑函数。媒体事件 error 来自 mpv，连接异常通过 disconnect 单独通知。 */
  on<K extends keyof PlayerEvents>(type: K, listener: (value: PlayerEvents[K]) => void) {
    const handle = (event: Event) => listener((event as CustomEvent<PlayerEvents[K]>).detail);
    this.addEventListener(type, handle);
    return () => this.removeEventListener(type, handle);
  }

  /** 关闭连接只释放本窗口的订阅和控制权，不会停止共享的 mpv 实例。 */
  close() {
    this.disconnect();
  }

  protected emit<K extends keyof PlayerEvents>(type: K, detail: PlayerEvents[K]) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  protected acceptsEvent?(event: AudioEvent, state: AudioState): boolean;

  protected async request(input: Outgoing | (() => Outgoing | undefined)) {
    const ready = this.connect();
    await ready;
    if (ready !== this.ready?.promise || !this.socket || !this.connected)
      throw new Error("播放器连接已关闭");
    const payload = typeof input === "function" ? input() : input;
    if (!payload) return;
    const requestId = String(++this.serial);
    const reply = Promise.withResolvers<Reply>();
    this.pending.set(requestId, reply);
    const timer = setTimeout(() => reply.reject(new Error("播放器请求超时")), 10_000);
    try {
      this.socket.send(JSON.stringify({ ...payload, requestId }));
      return await reply.promise;
    } finally {
      clearTimeout(timer);
      this.pending.delete(requestId);
    }
  }

  [Symbol.dispose]() {
    this.close();
  }

  /** v1 帧头为小端序。桌面端 x64 和 arm64 都是小端，直接借用本帧的连续样本，
   * 不为每个窗口的每一帧重新复制数据。带峰值的频谱按 [柱高, 峰值, ...] 交错。
   */
  static decodeFrame(buffer: ArrayBuffer, format: BinaryFormat): BinaryFrame {
    const view = new DataView(buffer);
    if (view.byteLength < 16 || view.getUint8(1) !== format.version)
      throw new Error("无效的采样帧头");
    const kind = view.getUint8(0);
    const count = view.getUint16(2, true);
    const sequence = view.getUint32(4, true);
    const time = view.getFloat64(8, true);
    const offset = kind === format.pcm ? format.pcmHeaderBytes : format.headerBytes;
    if (offset + count * 4 !== view.byteLength) throw new Error("无效的采样帧长度");
    const data = new Float32Array(buffer, offset, count);
    if (kind === format.spectrum) return { type: "spectrum", sequence, time, data };
    if (kind === format.waveform) return { type: "waveform", sequence, time, data };
    if (kind !== format.pcm) throw new Error("未知的采样帧类型");
    const sampleRate = view.getUint32(16, true);
    const channels = view.getUint16(20, true);
    if (!sampleRate || !channels || count % channels !== 0) throw new Error("无效的 PCM 格式");
    return { type: "pcm", sequence, time, sampleRate, channels, data };
  }
}
