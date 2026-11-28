import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";

import { PlayerClient } from "./client";
import type { PlayerConnection } from "./types";

export type PlayerRunOptions = {
  port?: number;
  token: string;
  ncmUrl: string;
  dataDir: string;
  execPath?: string;
  storeUrl?: string;
  origins?: string[];
  storeToken?: string;
  startupTimeoutMs?: number;
  logger?: (line: string) => void;
};

const executable = process.platform === "win32" ? "player.exe" : "player";
const defaultExecutable = fileURLToPath(new URL(`../${executable}`, import.meta.url));

/** 负责原生子进程的启动握手、连接和退出，与 Electron 的服务编排无关。 */
export class Player {
  readonly client: PlayerClient;
  readonly ready: Promise<void>;
  readonly closed: Promise<{ code: null | number; signal: null | NodeJS.Signals }>;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly token: string;
  private port?: number;
  private stopping?: Promise<void>;

  constructor(options: PlayerRunOptions) {
    const { logger, execPath, startupTimeoutMs = 15_000, ...config } = options;
    const env = Object.fromEntries(
      Object.entries(process.env).map(([name, value]) => [name, String(value)])
    ) as NodeJS.ProcessEnv;
    this.token = config.token;
    env["AIRA_PLAYER_CONFIG"] = JSON.stringify(config);
    this.child = spawn(execPath ?? defaultExecutable, [], {
      windowsHide: true,
      env,
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.client = new PlayerClient(async () => {
      await this.ready;
      return this.connection;
    });
    this.closed = new Promise((resolve) => {
      this.child.once("close", (code, signal) => {
        this.client.dispose();
        resolve({ code, signal });
      });
    });
    this.child.stdin.on("error", () => {});
    if (logger) createInterface({ input: this.child.stderr }).on("line", logger);
    else this.child.stderr.resume();

    this.ready = this.waitUntilReady(startupTimeoutMs);
    void this.ready.catch(() => this.stop()).catch(() => {});
  }

  get boundPort() {
    if (this.port === undefined) throw new Error("音频服务尚未就绪");
    return this.port;
  }

  get connection(): PlayerConnection {
    return { endpoint: `ws://127.0.0.1:${this.boundPort}/ws`, token: this.token };
  }

  private waitUntilReady(timeoutMs: number) {
    const lines = createInterface({ input: this.child.stdout });
    return new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => {
        clearTimeout(timer);
        lines.close();
        if (error) reject(error);
        else resolve();
      };
      const timer = setTimeout(() => finish(new Error("等待音频服务启动超时")), timeoutMs);
      this.child.once("error", finish);
      void this.closed.then(() => finish(new Error("音频服务在启动时退出")));
      lines.once("line", (line) => {
        try {
          const { port, type, protocolVersion } = JSON.parse(line);
          if (
            type !== "ready" ||
            protocolVersion !== 1 ||
            !Number.isInteger(port) ||
            port <= 0 ||
            port > 65_535
          ) {
            throw new Error("无效的音频服务启动消息");
          }
          this.port = port;
          finish();
          this.client.start();
        } catch (error) {
          finish(error instanceof Error ? error : new Error("解析音频服务启动消息失败"));
        }
      });
    });
  }

  stop() {
    return (this.stopping ??= this.shutdown());
  }

  private async shutdown() {
    this.client.dispose();
    // 在超时兜底前先关闭 stdin，让 Rust 结算播放历史并落盘。
    this.child.stdin.end();
    const kill = setTimeout(() => this.child.kill("SIGKILL"), 4_000);
    try {
      await this.closed;
    } finally {
      clearTimeout(kill);
    }
  }
}
