import type {
  PlayerQueue,
  PlayerState,
  PlayerCommand,
  SpectrumFrame,
  PlayerConnection
} from "./types";

type ServerMessage =
  | { type: "spectrum"; frame: null | SpectrumFrame }
  | { version: number; type: "snapshot"; state: PlayerState }
  | { ok: boolean; type: "ack"; error?: string; value?: unknown; requestId: string }
  | {
      type: "update";
      state: Partial<PlayerState> & {
        queueState?: Pick<PlayerQueue, "repeat" | "current" | "shuffle">;
      };
    };

type Pending = {
  reject: (error: Error) => void;
  resolve: (value: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
};

/**
 * WS 连接只保留一份最新快照。重连时重新握手，禁止自动重发未确认的 next 等非幂等命令。
 * 运行在 Electron 主进程和 renderer，传输层与 UI 的事件及数据补全独立。
 */
export class PlayerClient {
  private socket?: WebSocket;
  private connection?: Promise<void>;
  private reconnect?: ReturnType<typeof setTimeout>;
  private reconnectDelay = 250;
  private disposed = false;
  private sequence = 0;
  private readonly pending = new Map<string, Pending>();
  private readonly listeners = new Set<(state: PlayerState, reset: boolean) => void>();
  private readonly spectrumListeners = new Set<(frame: null | SpectrumFrame) => void>();
  private spectrumFps = 0;
  private _state?: PlayerState;

  constructor(
    private readonly endpoint: () => Promise<PlayerConnection>,
    private readonly socketFactory: (url: string) => WebSocket = (url) => new WebSocket(url)
  ) {}

  get state() {
    return this._state;
  }

  start() {
    if (this.disposed) return;
    void this.connect().catch(() => this.retry());
  }

  subscribe(listener: (state: PlayerState, reset: boolean) => void) {
    this.listeners.add(listener);
    if (this._state) listener(this._state, true);
    return () => this.listeners.delete(listener);
  }

  subscribeSpectrum(listener: (frame: null | SpectrumFrame) => void) {
    this.spectrumListeners.add(listener);
    return () => this.spectrumListeners.delete(listener);
  }

  setSpectrumFps(fps: number) {
    if (fps === this.spectrumFps) return;
    this.spectrumFps = fps;
    if (this.socket?.readyState === WebSocket.OPEN && this.connection) {
      void this.execute({ type: "spectrum", fps }).catch(() => {});
    }
  }

  async execute<T = unknown>(command: PlayerCommand): Promise<T> {
    await this.connect();
    const socket = this.socket;
    if (this.disposed || socket?.readyState !== WebSocket.OPEN) {
      throw new Error("播放器连接已关闭");
    }
    const requestId = String(++this.sequence);
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId);
        reject(new Error("播放器命令超时"));
      }, 20_000);
      this.pending.set(requestId, { resolve: (value) => resolve(value as T), reject, timer });
      try {
        socket.send(JSON.stringify({ type: "command", requestId, command }));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(requestId);
        reject(error);
      }
    });
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.reconnect);
    this.socket?.close();
    this.rejectPending();
    this.listeners.clear();
    this.spectrumListeners.clear();
  }

  private connect() {
    if (this.disposed) return Promise.reject(new Error("播放器连接已释放"));
    if (this.connection) return this.connection;
    clearTimeout(this.reconnect);
    this.reconnect = undefined;
    const connection = this.endpoint()
      .then(
        ({ token, endpoint }) =>
          new Promise<void>((resolve, reject) => {
            if (this.disposed) {
              reject(new Error("播放器连接已释放"));
              return;
            }
            const socket = this.socketFactory(endpoint);
            this.socket = socket;
            let ready = false;
            const timer = setTimeout(() => socket.close(), 6_000);
            socket.addEventListener(
              "open",
              () => {
                socket.send(JSON.stringify({ type: "hello", version: 1, token }));
              },
              { once: true }
            );
            socket.addEventListener(
              "close",
              () => {
                clearTimeout(timer);
                if (this.socket === socket) {
                  this.socket = undefined;
                  this.connection = undefined;
                  this.rejectPending();
                  this.emitSpectrum(null);
                  this.retry();
                }
                if (!ready) reject(new Error("播放器握手失败"));
              },
              { once: true }
            );
            socket.addEventListener("message", (event: MessageEvent<string>) => {
              if (this.socket !== socket) return;
              let data: ServerMessage;
              try {
                data = JSON.parse(event.data) as ServerMessage;
              } catch {
                socket.close();
                return;
              }
              if (data.type === "snapshot") {
                if (data.version !== 1) {
                  socket.close();
                  return;
                }
                clearTimeout(timer);
                ready = true;
                this.reconnectDelay = 250;
                this._state = data.state;
                resolve();
                this.emitState(true);
                if (this.spectrumFps > 0) {
                  void this.execute({ type: "spectrum", fps: this.spectrumFps }).catch(() => {});
                }
              } else if (ready) {
                this.receive(data);
              }
            });
          })
      )
      .catch((error: unknown) => {
        if (this.connection === connection) this.connection = undefined;
        this.retry();
        throw error;
      });
    this.connection = connection;
    return connection;
  }

  private receive(message: Exclude<ServerMessage, { type: "snapshot" }>) {
    switch (message.type) {
      case "update": {
        if (!this._state) return;
        const { queueState, ...patch } = message.state;
        const next = { ...this._state, ...patch };
        if (queueState) next.queue = { ...next.queue, ...queueState };
        this._state = next;
        this.emitState(false);
        break;
      }
      case "ack": {
        const pending = this.pending.get(message.requestId);
        if (!pending) return;
        this.pending.delete(message.requestId);
        clearTimeout(pending.timer);
        if (message.ok) pending.resolve(message.value);
        else pending.reject(new Error(message.error ?? "播放器命令失败"));
        break;
      }
      case "spectrum":
        this.emitSpectrum(message.frame);
        break;
    }
  }

  private emitState(reset: boolean) {
    const state = this._state;
    if (!state) return;
    for (const listener of this.listeners) listener(state, reset);
  }

  private emitSpectrum(frame: null | SpectrumFrame) {
    for (const listener of this.spectrumListeners) listener(frame);
  }

  private rejectPending() {
    for (const { timer, reject } of this.pending.values()) {
      clearTimeout(timer);
      reject(new Error("播放器连接已断开，操作结果未知"));
    }
    this.pending.clear();
  }

  private retry() {
    if (this.disposed || this.reconnect) return;
    this.reconnect = setTimeout(() => {
      this.reconnect = undefined;
      this.start();
    }, this.reconnectDelay);
    this.reconnectDelay = Math.min(5_000, this.reconnectDelay * 2);
  }
}
