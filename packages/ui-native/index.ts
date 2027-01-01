import { join } from "node:path";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import type { IPCTransportReceiveData } from "./bindings/IPCTransportReceiveData";
import type { IPCTransportNotifyData as NativeMessage } from "./bindings/IPCTransportNotifyData";

export type { IPCTransportReceiveData };
export type IPCTransportNotifyData = Exclude<
  NativeMessage,
  "RendererReady" | { SpotlightOpened: unknown }
>;
export type { Track } from "./bindings/Track";
export type { NotifyDetailData } from "./bindings/NotifyDetailData";

const defaultExecutable = join(
  import.meta.dirname,
  "dist",
  process.platform === "win32" ? "aira-music-ui-native.exe" : "aira-music-ui-native"
);

export interface UINativeRunOptions {
  dataDir: string;
  execPath?: string;
  softwareRendering?: boolean;
  execArgs?: readonly string[];
  cache?: { port: number; token: string };
  onNotify: (data: IPCTransportNotifyData) => void;
  logger?: (level: "debug" | "error", message: string) => void;
}

// serde_json 按整数传输 i64，ts-rs 对应 bigint。直接读取原文，避免先转成浮点数。
const idFields = new Set(["Play", "PlayNext", "Heart", "track_id", "Cover", "Artist", "Album"]);
function reviveId(key: string, value: unknown, context?: { source?: string }) {
  // 仅转换协议中的 i64 资源 ID；进度百分比和开窗请求序号保留 number。
  return typeof value === "number" && idFields.has(key)
    ? BigInt(context?.source ?? String(value))
    : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validId(value: unknown) {
  return typeof value === "bigint" && value > 0n && value <= BigInt(Number.MAX_SAFE_INTEGER);
}

function isNotify(value: unknown): value is Exclude<NativeMessage, "RendererReady"> {
  if (!isRecord(value) || Object.keys(value).length !== 1) return false;
  const reply = value["SpotlightOpened"];
  if (isRecord(reply)) {
    const id = reply["request_id"];
    return (
      typeof id === "number" &&
      Number.isInteger(id) &&
      id > 0 &&
      id <= 0xffffffff &&
      typeof reply["opened"] === "boolean"
    );
  }
  const uint = (n: unknown): n is number =>
    typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
  const panel = value["Panel"];
  if (isRecord(panel)) {
    if (
      !uint(panel["session"]) ||
      !panel["session"] ||
      !["mini", "lyric", "tray"].some((p) => panel["panel"] === p) ||
      (panel["track_id"] !== null && !validId(panel["track_id"]))
    )
      return false;
    const action = panel["action"];
    const allowed = [
      "Opened",
      "Closed",
      "Failed",
      "ShowMain",
      "Focus",
      "Queue",
      "Comments",
      "Desktop",
      "Restart",
      "Quit",
      "Roman",
      "Translation"
    ];
    if (typeof action === "string") return allowed.includes(action);
    if (!isRecord(action) || Object.keys(action).length !== 1) return false;
    return (
      uint(action["Jump"]) ||
      uint(action["Shortcut"]) ||
      (uint(action["Font"]) && action["Font"] >= 14 && action["Font"] <= 72) ||
      action["Color"] === null ||
      (uint(action["Color"]) && action["Color"] <= 0xffffff)
    );
  }
  const radio = value["Radio"];
  if (isRecord(radio)) {
    if (
      !uint(radio["session"]) ||
      !radio["session"] ||
      (radio["track_id"] !== null && !validId(radio["track_id"]))
    )
      return false;
    const action = radio["action"];
    if (typeof action === "string")
      return ["Opened", "Failed", "Closed", "Comments", "Dislike", "EndIntelligence"].includes(
        action
      );
    if (!isRecord(action) || Object.keys(action).length !== 1) return false;
    const panel = action["Panel"];
    return (
      uint(action["Jump"]) ||
      uint(action["Shortcut"]) ||
      (isRecord(panel) && typeof panel["expanded"] === "boolean" && uint(panel["revision"]))
    );
  }
  const command = value["Player"];
  if (typeof command === "string")
    return ["Previous", "Toggle", "Next", "Shuffle", "CycleRepeat"].includes(command);
  if (isRecord(command) && Object.keys(command).length === 1) {
    const seek = command["Seek"];
    if (isRecord(seek))
      return (
        validId(seek["track_id"]) &&
        typeof seek["percent"] === "number" &&
        seek["percent"] >= 0 &&
        seek["percent"] <= 100
      );
    return ["Play", "PlayNext", "Heart"].some((k) => validId(command[k]));
  }
  const detail = value["Detail"];
  if (!isRecord(detail)) return false;
  const [key, extra] = Object.keys(detail);
  if (extra !== undefined) return false;
  if (key !== "Cover" && key !== "Artist" && key !== "Album") return false;
  const id = detail[key];
  return typeof id === "bigint" && BigInt.asIntN(64, id) === id;
}

function encode(data: IPCTransportReceiveData) {
  // Node 22+ / Electron 支持 JSON.rawJSON，保留 Rust 所需的 JSON 数字类型。
  const { rawJSON } = JSON as JSON & { rawJSON: (text: string) => unknown };
  return JSON.stringify(data, (_, value: unknown) => {
    if (typeof value !== "bigint") return value;
    if (BigInt.asIntN(64, value) !== value) throw new RangeError("ui-native ID 超出 i64 范围");
    return rawJSON(String(value));
  });
}

export class UINative {
  private readonly child: ChildProcessWithoutNullStreams;
  private stopping?: Promise<void>;
  private requestId = 0;
  private opening?: { id: number; result: Promise<boolean>; finish: (opened: boolean) => void };
  readonly ready: Promise<void>;
  private readonly probe = Promise.withResolvers<boolean>();
  readonly closed: Promise<{ code: null | number; signal: null | NodeJS.Signals }>;

  static run(options: UINativeRunOptions) {
    return new UINative(options);
  }

  private constructor(options: UINativeRunOptions) {
    const child = spawn(options.execPath ?? defaultExecutable, options.execArgs ?? [], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      env: {
        ...process.env,
        ...(process.platform === "linux" &&
          options.softwareRendering && {
            VK_LOADER_DRIVERS_SELECT: "*lvp*",
            LIBGL_ALWAYS_SOFTWARE: "true"
          }),
        AIRA_UI_NATIVE_DATA_DIR: options.dataDir,
        ...(options.cache && {
          AIRA_CACHE_PORT: String(options.cache.port),
          AIRA_CACHE_TOKEN: options.cache.token
        })
      }
    });
    this.child = child;

    // 原生端的 stdout 只传 notify，管道随子进程创建即可写入。
    this.ready = once(child, "spawn").then(() => undefined);
    this.closed = new Promise((resolve) => {
      child.once("close", (code, signal) => {
        // 先通知服务层决定是否重启，再让等待开窗的调用检查接替进程。
        resolve({ code, signal });
        this.probe.resolve(false);
        this.opening?.finish(false);
      });
    });
    const onError = (error: Error) => {
      if (!this.stopping) options.logger?.("error", error.message);
    };
    child.on("error", onError);
    child.stdin.on("error", onError);
    const lines = (input: NodeJS.ReadableStream) => {
      const reader = createInterface({ input, crlfDelay: Infinity });
      reader.on("error", onError);
      return reader;
    };
    lines(child.stderr).on("line", (line) => options.logger?.("debug", line));
    lines(child.stdout).on("line", (line) => {
      if (!line.trim() || this.stopping) return;
      try {
        const data: unknown = JSON.parse(line, reviveId);
        if (data === "RendererReady") return this.probe.resolve(true);
        if (!isNotify(data)) return options.logger?.("error", "ui-native 收到未知消息");
        if ("SpotlightOpened" in data) {
          const { opened, request_id } = data.SpotlightOpened;
          if (this.opening?.id === request_id) this.opening.finish(opened);
          return;
        }
        options.onNotify(data);
      } catch (error) {
        options.logger?.("error", `ui-native 处理消息失败 ${error}`);
      }
    });
  }

  // Linux 的 GPU 初始化可能卡在驱动内部。超时后回收子进程，不能一直占着启动状态。
  async waitForRenderer(timeoutMs = 20_000) {
    const timer = setTimeout(() => this.probe.resolve(false), timeoutMs);
    const ready = await this.probe.promise;
    clearTimeout(timer);
    if (!ready) await this.stop();
    return ready;
  }

  get pid() {
    return this.child.pid;
  }

  get running() {
    return (
      !this.stopping &&
      this.child.stdin.writable &&
      this.child.pid !== undefined &&
      this.child.exitCode === null &&
      this.child.signalCode === null
    );
  }

  openSpotlight(): Promise<boolean> {
    if (!this.running) return Promise.resolve(false);
    if (this.opening) return this.opening.result;
    // 同时点两个入口只发一个开窗请求。超时、断管或进程退出都要唤醒等待方，
    // 迟到的回执不能结束后续的新请求。
    const id = (this.requestId = (this.requestId % 0xffffffff) + 1);
    const { resolve, promise: result } = Promise.withResolvers<boolean>();
    const finish = (opened: boolean) => {
      if (this.opening?.id !== id) return;
      clearTimeout(timer);
      this.opening = undefined;
      resolve(opened);
    };
    const timer = setTimeout(() => finish(false), 2000);
    this.opening = { id, result, finish };
    void this.send({ OpenSpotlight: id }).catch(() => finish(false));
    return result;
  }

  async send(data: IPCTransportReceiveData): Promise<void> {
    await this.ready;
    if (!this.running) throw new Error("ui-native 未运行");
    const line = encode(data) + "\n";
    await new Promise<void>((resolve, reject) => {
      this.child.stdin.write(line, (error) => (error ? reject(error) : resolve()));
    });
  }

  stop(timeoutMs = 2_000): Promise<void> {
    if (this.stopping) return this.stopping;
    this.opening?.finish(false);
    const running = this.running;
    this.child.stdin.end();
    if (running) this.child.kill();
    const timer = setTimeout(() => this.child.kill("SIGKILL"), timeoutMs);
    this.stopping = this.closed.then(() => clearTimeout(timer));
    return this.stopping;
  }
}
