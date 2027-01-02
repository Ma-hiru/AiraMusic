import { join } from "node:path";
import { createInterface } from "node:readline";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import { type ClientRole, playerSocketOptions, type PlayerConnection } from "./api";

export type * from "./api";

export interface PlayerRunOptions {
  key: string;
  port: number;
  execPath?: string;
  observerKey?: string;
  /** 显式指定时限制从 spawn 到 ready 的总时长，不再按阶段调整。 */
  startupTimeoutMs?: number;
  execArgs?: readonly string[];
  logger?: (level: "debug" | "error", message: string) => void;
}

const defaultExecutable = join(
  import.meta.dirname,
  "dist",
  process.platform === "win32" ? "aira-music-player.exe" : "aira-music-player"
);

// Rust tracing 以 JSON 行写入 stderr。动态加载器、panic 和 anyhow 的裸文本
// 也走同一管道，不能把这些消息当成 Rust 已经进入 main 的信号。
function parseTrace(line: string) {
  try {
    const record = JSON.parse(line);
    if (
      typeof record?.level !== "string" ||
      typeof record.target !== "string" ||
      typeof record.fields?.message !== "string"
    )
      return;
    const { message, ...fields } = record.fields;
    const detail = Object.keys(fields).length ? " " + JSON.stringify(fields) : "";
    return {
      startup: record.target === "player::startup",
      level:
        record.level === "ERROR" || record.level === "WARN"
          ? ("error" as const)
          : ("debug" as const),
      text: `[${record.target}] [${record.level}] ${message}${detail}`
    };
  } catch {
    return;
  }
}

function readyPort(line: string, requested: number): number {
  const record = JSON.parse(line);
  const port = record?.port;
  if (
    record?.type !== "ready" ||
    record.protocolVersion !== 1 ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    (requested !== 0 && requested !== port)
  )
    throw new Error("Player 就绪消息无效");
  return port;
}

/** 进程句柄在 spawn 后立即返回，宿主在等待就绪时也能主动终止启动。 */
export class Player {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly keys: Record<ClientRole, string>;
  private port?: number;
  private stopping?: Promise<void>;
  readonly ready: Promise<void>;
  readonly closed: Promise<{ code: null | number; signal: null | NodeJS.Signals }>;

  static run(options: PlayerRunOptions) {
    return new Player(options);
  }

  private constructor(options: PlayerRunOptions) {
    const { key, port, logger, execArgs = [], execPath = defaultExecutable } = options;
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("Player 端口无效");
    this.keys = { controller: key, observer: options.observerKey ?? key };
    if (Object.values(this.keys).some((value) => !/^[a-zA-Z0-9_-]+$/.test(value)))
      throw new Error("Player 密钥必须是非空的 WebSocket 子协议安全字符串");
    const start = performance.now();
    const child = spawn(execPath, [...execArgs, "--port", String(port)], {
      windowsHide: true,
      env: Object.assign({}, process.env, {
        AIRA_PLAYER_KEY: key,
        AIRA_PLAYER_OBSERVER_KEY: this.keys.observer
      })
    });

    this.child = child;
    const started = Promise.withResolvers<void>();
    const elapsed = () => Math.round(performance.now() - start);
    const prefix = () => `[pid=${child.pid} +${elapsed()}ms]`;
    // macOS 首次加载随包的 libmpv 和 FFmpeg 时会逐个校验动态库。只给进入
    // Rust 前的加载阶段留出余量，首条启动记录后仍限时 15 秒，后续日志不续期。
    const coldStart = process.platform === "darwin" && options.startupTimeoutMs === undefined;
    let stage: string | undefined;
    const timeout = () => {
      started.reject(
        new Error(`Player 启动超时 ${prefix()} ${stage ?? "尚未收到 Rust 启动记录，等待进程加载"}`)
      );
    };
    let timer = setTimeout(timeout, options.startupTimeoutMs ?? (coldStart ? 60_000 : 15_000));
    child.once("spawn", () => logger?.("debug", `${prefix()} 子进程已创建，等待 Rust 启动`));
    this.closed = new Promise((resolve) => {
      child.once("close", (code, signal) => {
        this.port = undefined;
        started.reject(new Error(`Player 在就绪前退出 (${signal ?? code})`));
        resolve({ code, signal });
      });
    });
    child.on("error", (error) => started.reject(error));
    createInterface({ input: child.stderr }).on("line", (line) => {
      const trace = parseTrace(line);
      // stdout 和 stderr 独立调度，ready 可能先到。此时只转发迟到的日志，
      // 不能重建已清理的定时器，否则进程退出时还会多等一次超时。
      if (trace?.startup && this.port === undefined && !this.stopping) {
        if (!stage && coldStart) {
          clearTimeout(timer);
          timer = setTimeout(timeout, 15_000);
        }
        stage = `最后阶段 +${elapsed()}ms ${trace.text}`;
      }
      logger?.(trace?.level ?? "error", `${prefix()} ${trace?.text ?? line}`);
    });
    // readline 负责拼合跨 chunk 的第一行。握手失败不向日志透传原始数据。
    createInterface({ input: child.stdout }).once("line", (line) => {
      if (this.stopping) return;
      try {
        this.port = readyPort(line, port);
        started.resolve();
      } catch {
        started.reject(new Error("Player 就绪消息无效"));
      }
    });
    this.ready = started.promise.finally(() => clearTimeout(timer));
    // 直接使用子包的调用方也不会因握手失败遗留进程。与服务管理器的清理共用 stop。
    void this.ready.catch(() => this.stop()).catch((error) => logger?.("error", String(error)));
  }

  get running() {
    return (
      !this.stopping &&
      this.port !== undefined &&
      this.child.exitCode === null &&
      this.child.signalCode === null
    );
  }

  getCredentials(role: ClientRole) {
    if (!this.running || !this.port) throw new Error("Player 服务未运行");
    return { port: this.port, key: this.keys[role] };
  }

  getConnection(role: ClientRole = "observer"): PlayerConnection {
    return playerSocketOptions(this.getCredentials(role), role);
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    // EOF 让 Rust 有机会先断开 WS、释放 mpv。只有子进程无响应时才强制结束。
    this.child.stdin.end();
    const kill = setTimeout(() => this.child.kill("SIGKILL"), 2_000);
    const timeout = Promise.withResolvers<never>();
    const deadline = setTimeout(() => timeout.reject(new Error("Player 退出超时")), 4_000);
    this.stopping = Promise.race([this.closed, timeout.promise])
      .then(() => undefined)
      .catch((error: unknown) => {
        this.stopping = undefined;
        throw error;
      })
      .finally(() => {
        clearTimeout(kill);
        clearTimeout(deadline);
      });
    return this.stopping;
  }
}
