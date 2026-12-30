import { Log } from "@/common/lib/log";
import { delay } from "@/common/utils/time";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { RendererRuntime } from "@/common/lib/runtime";
import { Listenable } from "@/common/utils/listenable";
import {
  platform_when,
  platform_field,
  platform_getter,
  platform_setter
} from "@/common/utils/platform";
import {
  type Message,
  type MessageData,
  type MessageDirection,
  type MessageSingleEvent
} from "@mahiru/ipc/types";

export type RendererWindowEvent = MessageData<"bus_deliver_window_event">["action"];

export const RendererWindowLabelMap = <Record<WindowType, string>>{
  main: import.meta.env.APP_NAME,
  tray: "托盘",
  miniplayer: "迷你播放器",
  lyric: "歌词",
  radio: "播放器",
  image: "图片",
  display: "拆分",
  comments: "评论",
  login: "登录",
  agent: "智能体",
  about: "关于"
};

export class RendererWindow extends Listenable<"react-ready" | RendererWindowEvent> {
  readonly type: WindowType;
  readonly label: string;
  private readonly disposers = new Set<NormalFunc>();
  private _opened: boolean;
  private _show: boolean;
  private _max: boolean;
  private _min: boolean;
  private _fullscreen: boolean;
  private _focus: boolean;
  private _reactReady: boolean;
  private _pin: boolean;
  @platform_field("darwin", false)
  private _auto_hidden_traffic_light = RendererRuntime.currentWindowType === "main";

  get isMin() {
    return this._min;
  }

  set isMin(min) {
    this._min = min;
    this.executeListeners();
  }

  get isMax() {
    return this._max;
  }

  set isMax(max) {
    this._max = max;
    this.executeListeners();
  }

  get isShow() {
    return this._show;
  }

  set isShow(show) {
    this._show = show;
    this.executeListeners();
  }

  get isFullscreen() {
    return this._fullscreen;
  }

  set isFullscreen(fullscreen) {
    this._fullscreen = fullscreen;
    this.executeListeners();
  }

  get isFocus() {
    return this._focus;
  }

  set isFocus(focus) {
    this._focus = focus;
    this.executeListeners();
  }

  get isPin() {
    return this._pin;
  }

  set isPin(pin) {
    this._pin = pin;
    this.executeListeners();
  }

  get opened() {
    return this._opened;
  }

  set opened(opened) {
    this._opened = opened;
    this.executeListeners();
  }

  get bounds() {
    const { promise, resolve } = Promise.withResolvers<{
      x: number;
      y: number;
      width: number;
      height: number;
      workAreaWidth: number;
      workAreaHeight: number;
    }>();
    RendererIPC.NormalChannel.send("invoke_window_bounds", undefined)
      .then(resolve)
      .catch(() =>
        resolve({ x: 0, y: 0, width: 0, height: 0, workAreaHeight: 0, workAreaWidth: 0 })
      );
    return promise;
  }

  get reactReady() {
    return this._reactReady;
  }

  set reactReady(ready) {
    this._reactReady = ready;
    this.executeListeners("react-ready");
  }

  @platform_getter("darwin", false)
  get auto_hidden_traffic_light() {
    return this._auto_hidden_traffic_light;
  }

  @platform_setter("darwin")
  set auto_hidden_traffic_light(hidden) {
    this._auto_hidden_traffic_light = hidden;
  }

  private constructor(type: WindowType) {
    super(`AppWindow(${type})`);
    this.type = type;
    this.label = RendererWindowLabelMap[type] || RendererRuntime.name;
    this._opened = this.type === RendererRuntime.currentWindowType;
    this._max = false;
    this._min = false;
    this._show = false;
    this._focus = false;
    this._fullscreen = false;
    this._pin = false;
    this._reactReady = this.type === RendererRuntime.currentWindowType;
    this.initStatus();
    platform_when("darwin", () => {
      if (this.type === RendererRuntime.currentWindowType) {
        this.disposers.add(
          this.addEventListener(
            "focus",
            () => this._auto_hidden_traffic_light && this.traffic_light(true)
          )
        );
        this.disposers.add(
          this.addEventListener(
            "blur",
            () => this._auto_hidden_traffic_light && this.traffic_light(false)
          )
        );
      }
    });
  }

  private initStatus() {
    this.disposers.add(
      RendererIPC.MessageChannel.listen(
        "bus_deliver_window_event",
        "process",
        this.updateStatus.bind(this)
      )
    );
    RendererIPC.NormalChannel.send("invoke_window_opened", this.type).then(
      (opened) => (this.opened = opened)
    );
    RendererIPC.NormalChannel.send("invoke_window_shown", this.type).then(
      (opened) => (this.isShow = opened)
    );
    RendererIPC.NormalChannel.send("invoke_window_maximized", this.type).then(
      (isMax) => (this.isMax = isMax)
    );
    RendererIPC.NormalChannel.send("invoke_window_fullscreen", this.type).then(
      (isFullscreen) => (this.isFullscreen = isFullscreen)
    );
    RendererIPC.NormalChannel.send("invoke_window_pinned", this.type).then(
      (isPin) => (this.isPin = isPin)
    );
    if (
      this.type !== RendererRuntime.currentWindowType &&
      this.type !== "all" &&
      this.type !== "process"
    ) {
      this.disposers.add(
        RendererIPC.MessageChannel.listen(
          "bus_deliver_react_ready",
          "all" satisfies WindowTypeAll,
          ({ data }) => {
            if (data.type === "ready" && data.sender === this.type) {
              this.reactReady = true;
            }
          }
        )
      );
    }
  }

  private updateStatus({ type, action }: MessageData<"bus_deliver_window_event">) {
    if (type !== this.type) return;
    switch (action) {
      case "show": {
        this.opened = true;
        this.isShow = true;
        break;
      }
      case "close": {
        this.opened = false;
        this.isShow = false;
        this.isMax = false;
        this.isMin = false;
        this.isFullscreen = false;
        this.reactReady = false;
        break;
      }
      case "hide": {
        this.isShow = false;
        this.opened = true;
        break;
      }
      case "maximize": {
        this.isMax = true;
        this.opened = true;
        this.isShow = true;
        break;
      }
      case "unmaximize": {
        this.isMax = false;
        this.opened = true;
        this.isShow = true;
        break;
      }
      case "minimize": {
        this.isMin = true;
        this.opened = true;
        this.isShow = true;
        break;
      }
      case "unminimize": {
        this.isMin = false;
        this.opened = true;
        this.isShow = true;
        break;
      }
      case "enter-fullscreen": {
        this.isFullscreen = true;
        this.opened = true;
        this.isShow = true;
        break;
      }
      case "leave-fullscreen": {
        this.isFullscreen = false;
        this.opened = true;
        this.isShow = true;
        break;
      }
      case "focus": {
        this.isFocus = true;
        this.opened = true;
        this.isShow = true;
        break;
      }
      case "blur": {
        this.isFocus = false;
        break;
      }
      case "ready": {
        this.opened = true;
        break;
      }
      case "always-on-top-changed":
        RendererIPC.NormalChannel.send("invoke_window_pinned", this.type).then(
          (isPin) => (this.isPin = isPin)
        );
        break;
    }
    this.executeListeners(action);
  }

  closeThen(cb: NormalFunc<[e: this]>) {
    if (!this.opened) return this.wrapListener(cb)(this);
    const listener = () => {
      !this.opened && this.wrapListener(cb)(this);
      !this.opened && this.removeListener(listener);
    };
    this.addListener(listener);
    this.close();
  }

  closeAwait() {
    return new Promise<void>((resolve) => {
      this.closeThen(() => resolve());
    });
  }

  onCloseThen(cb: NormalFunc<[e: this]>) {
    if (!this.opened) return this.wrapListener(cb)(this);
    const listener = () => {
      !this.opened && this.wrapListener(cb)(this);
      !this.opened && this.removeListener(listener);
    };
    this.addListener(listener);
  }

  listenMessage<T extends MessageSingleEvent>(
    event: T,
    callback: NormalFunc<[data: MessageData<T>]>,
    options?: {
      id?: string;
      once?: boolean;
    }
  ): NormalFunc {
    return RendererIPC.MessageChannel.listen(event, this.type, callback, options);
  }

  /** all专用 */
  listenMessageAll<T extends MessageSingleEvent>(
    event: T,
    callback: NormalFunc<[message: Message<T, MessageDirection["receive"]>]>,
    options?: {
      id?: string;
      once?: boolean;
    }
  ): NormalFunc {
    return RendererIPC.MessageChannel.listen(
      event,
      "all" satisfies WindowTypeAll,
      callback,
      options
    );
  }

  removeMessageHandler(id: string) {
    return RendererIPC.MessageChannel.remove(id);
  }

  send<T extends MessageSingleEvent>(type: T, data: MessageData<T>) {
    return RendererIPC.MessageChannel.send(type, this.type, data);
  }

  open() {
    RendererIPC.NormalChannel.send("event_window_open", this.type);
  }

  checkAndShow() {
    RendererIPC.NormalChannel.send("event_window_check_and_show", this.type);
  }

  reactReadyAwait(options: { signal?: AbortSignal } = {}): Promise<void> {
    if (this.reactReady) {
      if (options.signal && options.signal.aborted) return Promise.resolve();
      this.checkAndShow();
      return delay(50);
    }

    const { reject, promise, resolve } = Promise.withResolvers<void>();
    const listenerState: { timer?: number; settled?: boolean; remove?: NormalFunc } = {};

    const finish = (callback = resolve) => {
      if (listenerState.settled) return;
      listenerState.settled = true;

      listenerState.remove?.();
      options.signal?.removeEventListener("abort", abort);
      listenerState.timer && clearTimeout(listenerState.timer);

      callback();
    };
    const ok = () => {
      this.focus();
      finish(() => {
        resolve();
        // 窗口就绪后同步主题和曲目信息
        RendererIPC.MessageChannel.commit("bus_dispatch_update", ["theme", "track-meta"]);
      });
    };
    const abort = () => {
      finish(() => {
        const error = new Error("窗口就绪等待已取消");
        error.name = "AbortError";
        reject(error);
      });
    };
    const timeout = () => {
      finish(() => {
        const error = new Error("窗口就绪等待超时");
        error.name = "TimeoutError";
        reject(error);
      });
    };
    const listener = () => {
      if (!this.reactReady) return;
      listenerState.remove?.(); // 虽然finish（ok）会清理，但还是先清理一下，以免短时间重复触发来不及finish
      listenerState.timer && clearTimeout(listenerState.timer); // 清理超时逻辑
      listenerState.timer = window.setTimeout(ok, 100);
    };

    if (options.signal?.aborted) {
      abort();
      return promise;
    } else if (this.reactReady) {
      ok();
      return promise;
    }

    // 超时走 timeout，否则走 listener，取消走 abort
    listenerState.remove = this.addEventListener("react-ready", listener);
    listenerState.timer = window.setTimeout(timeout, 5_000);
    options.signal?.addEventListener("abort", abort, { once: true });

    // 最终都会触发 react-ready 事件
    if (this.opened) {
      RendererIPC.MessageChannel.send("bus_deliver_react_ready", this.type, {
        type: "isReady",
        target: this.type
      });
    } else {
      this.open();
    }

    return promise;
  }

  devTools() {
    import.meta.env.DEV && RendererIPC.NormalChannel.send("event_window_debug", this.type);
  }

  traffic_light(enabled = true) {
    RendererIPC.NormalChannel.send("event_window_traffic_light", { type: this.type, enabled });
  }

  close() {
    RendererIPC.NormalChannel.send("event_window_close", this.type);
  }

  focus() {
    RendererIPC.NormalChannel.send("event_window_focus", this.type);
  }

  hide() {
    RendererIPC.NormalChannel.send("event_window_hidden", this.type);
  }

  maximize() {
    RendererIPC.NormalChannel.send("event_window_maximize", this.type);
  }

  unmaximize() {
    RendererIPC.NormalChannel.send("event_window_unmaximize", this.type);
  }

  minimize() {
    RendererIPC.NormalChannel.send("event_window_minimize", this.type);
  }

  unminimize() {
    RendererIPC.NormalChannel.send("event_window_unminimize", this.type);
  }

  show() {
    RendererIPC.NormalChannel.send("event_window_show", this.type);
  }

  penetrate(penetrate: boolean) {
    RendererIPC.NormalChannel.send("event_window_penetrate", {
      type: this.type,
      penetrate
    });
  }

  resize(
    props: Partial<{
      x: number;
      y: number;
      width: number;
      deltaX: number;
      deltaY: number;
      height: number;
      type: WindowType;
      deltaWidth: number;
      deltaHeight: number;
    }>
  ) {
    if (
      props.deltaX != null ||
      props.deltaY != null ||
      props.deltaWidth != null ||
      props.deltaHeight != null
    ) {
      RendererIPC.NormalChannel.send("event_window_resize_delta", {
        type: this.type,
        ...props
      });
      return;
    }
    RendererIPC.NormalChannel.send("event_window_resize", {
      ...props,
      type: this.type
    });
  }

  move(props: Partial<{ x: number; y: number; deltaX: number; deltaY: number; type: WindowType }>) {
    RendererIPC.NormalChannel.send("event_window_move", {
      type: this.type,
      ...props
    });
  }

  pin() {
    RendererIPC.NormalChannel.send("event_window_pin", {
      type: this.type,
      pin: true
    });
  }

  unpin() {
    RendererIPC.NormalChannel.send("event_window_pin", {
      type: this.type,
      pin: false
    });
  }

  title(title: Optional<string>, defaultTitle = import.meta.env.APP_NAME) {
    RendererIPC.NormalChannel.send("event_window_title", {
      type: this.type,
      title: title || defaultTitle
    });
  }

  get isMainWindow() {
    return this.type === "main";
  }

  [Symbol.toPrimitive]() {
    return `AppWindow(${this.type})`;
  }

  override [Symbol.dispose]() {
    for (const disposer of this.disposers) {
      try {
        disposer();
      } catch (err) {
        Log.error("RendererWindow[Symbol.dispose]", err);
      }
    }
    super[Symbol.dispose]();
  }

  private static winCache = new Map<WindowType, RendererWindow>();

  static get(type: WindowType) {
    if (this.winCache.has(type)) return this.winCache.get(type)!;

    const instance = new RendererWindow(type);
    this.winCache.set(type, instance);
    return instance;
  }

  static get isMain() {
    return RendererRuntime.currentWindowType === "main";
  }

  static get process() {
    return this.get("process");
  }

  static get agent() {
    return this.get("agent");
  }

  static get comment() {
    return this.get("comments");
  }

  static get display() {
    return this.get("display");
  }

  static get image() {
    return this.get("image");
  }

  static get current() {
    return this.get(RendererRuntime.currentWindowType);
  }

  static get main() {
    return this.get("main");
  }

  static get mini() {
    return this.get("miniplayer");
  }

  static get radio() {
    return this.get("radio");
  }

  static get lyric() {
    return this.get("lyric");
  }

  static get all() {
    return this.get("all");
  }

  static panic(message: string, error?: string) {
    RendererIPC.NormalChannel.send("event_debug_fatal", { message, error });
  }

  static [Symbol.dispose]() {
    this.winCache.clear();
  }

  static {
    queueMicrotask(() => {
      // 广播自己的状态
      const sendStatus = () => {
        RendererIPC.MessageChannel.send("bus_deliver_react_ready", "all", {
          type: "ready",
          sender: RendererRuntime.currentWindowType
        });
      };

      // 回答其他窗口的询问消息
      RendererIPC.MessageChannel.listen("bus_deliver_react_ready", "all", ({ data }) => {
        if (data.type !== "isReady") return;
        if (data.target !== RendererRuntime.currentWindowType) return;
        sendStatus();
      });

      setTimeout(sendStatus, 300);
    });
  }
}

export class RendererWindowVisible extends Listenable<"visible-change"> {
  private readonly unlisten: NormalFunc;
  readonly win: RendererWindow;
  visible: boolean;

  constructor(win: RendererWindow) {
    super(`${win.type} visible`);
    this.win = win;
    this.visible = this.snapshot();
    this.unlisten = this.listen();
  }

  private listen() {
    const on_change = () => {
      const _old = this.visible;
      const _new = this.snapshot();
      if (_old === _new) return;
      this.visible = _new;
      this.executeListeners("visible-change");
    };

    this.win.addListener(on_change);
    document.addEventListener("visibilitychange", on_change);
    return () => {
      this.win.removeListener(on_change);
      document.removeEventListener("visibilitychange", on_change);
    };
  }

  private snapshot() {
    return this.win.isShow && !this.win.isMin && document.visibilityState === "visible";
  }

  [Symbol.toPrimitive](type: string) {
    if (type === "string")
      return `${this.win.type} visibility: ${this.visible ? "visible" : "hidden"}`;
    return this.visible;
  }

  override [Symbol.dispose]() {
    this.unlisten();
    super[Symbol.dispose]();
  }
}

queueMicrotask(() => {
  RendererWindow.current.title(RendererWindow.current.label);
});
