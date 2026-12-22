import { join } from "node:path";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import type { IPCTransportNotifyData } from "./bindings/IPCTransportNotifyData";
import type { IPCTransportReceiveData } from "./bindings/IPCTransportReceiveData";

export type { IPCTransportNotifyData, IPCTransportReceiveData };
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
  execArgs?: readonly string[];
  cache?: { port: number; token: string };
  onNotify: (data: IPCTransportNotifyData) => void;
  logger?: (level: "debug" | "error", message: string) => void;
}

// serde_json 按整数传输 i64，ts-rs 对应 bigint。直接读取原文，避免先转成浮点数。
function reviveId(_key: string, value: unknown, context?: { source?: string }) {
  // 只有 ID 使用 i64。进度百分比可以是小数，不能经过 BigInt。
  return typeof value === "number" && _key !== "percent"
    ? BigInt(context?.source ?? String(value))
    : value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function validId(value: unknown) {
  return typeof value === "bigint" && value > 0n && value <= BigInt(Number.MAX_SAFE_INTEGER);
}

function isNotify(value: unknown): value is IPCTransportNotifyData {
  if (!isRecord(value) || Object.keys(value).length !== 1) return false;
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
  readonly ready: Promise<void>;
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
        resolve({ code, signal });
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
        if (isNotify(data)) options.onNotify(data);
        else options.logger?.("error", "ui-native 收到未知消息");
      } catch (error) {
        options.logger?.("error", `ui-native 处理消息失败 ${error}`);
      }
    });
  }

  get pid() {
    return this.child.pid;
  }

  get running() {
    return (
      !this.stopping &&
      this.child.pid !== undefined &&
      this.child.exitCode === null &&
      this.child.signalCode === null
    );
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
    // 原生端读到 EOF 只会结束监听线程，窗口进程仍需单独停止。
    this.child.stdin.end();
    if (this.running) this.child.kill();
    const timer = setTimeout(() => this.child.kill("SIGKILL"), timeoutMs);
    this.stopping = this.closed.then(() => clearTimeout(timer));
    return this.stopping;
  }
}
