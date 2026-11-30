import { join } from "node:path";
import { mkdirSync, createWriteStream } from "node:fs";
import { getArgValue } from "@/utils/args";
import { MainRuntime } from "@/lib/runtime";
import { MainPathResolver } from "@/lib/path-resolver";
import { listLogFiles, createLogArchive } from "@/lib/log-export";
import {
  Colors,
  LogLevel,
  colorText,
  createLog,
  ParseLogLevel,
  type LoggerWriter,
  type Log as LogInstance
} from "@mahiru/log";

import { createCtxRunning } from "./async_store";

const logLevelArg = getArgValue("log-level");
const level = ParseLogLevel(logLevelArg || process.env.APP_LOG_LEVEL);

const raw_console = globalThis.console;

class ContextLoggerWriter implements LoggerWriter {
  constructor(private readonly writer: LoggerWriter) {}

  private format(input: string) {
    const context = LogAsyncStorage.getStore();
    if (!context?.traceId) return input;
    if (Array.isArray(context.traceId))
      return `${input} [${colorText(Colors.red, context.traceId.join(":"))}]`;
    return `${input} [${colorText(Colors.red, context.traceId)}]`;
  }

  log(input: string) {
    this.writer.log(this.format(input));
  }

  warn(input: string) {
    this.writer.warn(this.format(input));
  }

  error(input: string) {
    this.writer.error(this.format(input));
  }

  trace(input: string) {
    this.writer.trace(this.format(input));
  }

  debug(input: string) {
    this.writer.debug(this.format(input));
  }
}

class LoggerFileWriter implements LoggerWriter {
  now;
  dir;
  fileName;
  path;
  stream;

  constructor() {
    this.now = new Date();
    this.dir = MainPathResolver.logDir;
    this.fileName = `${this.now.getFullYear()}-${(this.now.getMonth() + 1).toString().padStart(2, "0")}-${this.now
      .getDate()
      .toString()
      .padStart(2, "0")}_${this.now.getHours().toString().padStart(2, "0")}-${this.now
      .getMinutes()
      .toString()
      .padStart(2, "0")}-${this.now.getSeconds().toString().padStart(2, "0")}.log`;

    mkdirSync(this.dir, { recursive: true });

    this.path = join(this.dir, this.fileName);
    this.stream = createWriteStream(this.path, { flags: "a", encoding: "utf8" });

    process.on("beforeExit", () => {
      this.stream.end();
      this.stream.close();
    });
  }

  write(input: string) {
    this.stream.write(input + "\n");
  }

  log(input: string) {
    this.write(input);
  }

  warn(input: string) {
    this.write(input);
  }

  error(input: string) {
    this.write(input);
  }

  trace(input: string) {
    this.write(input);
  }

  debug(input: string) {
    this.write(input);
  }
}

type LogCtx = {
  traceId: string | string[];
};

export const { AsyncStorage: LogAsyncStorage, runWithContext: runWithLogContext } =
  createCtxRunning<LogCtx>(
    {
      traceId: "unknown"
    },
    (ctx, defaultCtx, parentCtx) => {
      const final: string[] = [];
      const add_ctx = (ctx: Optional<Partial<LogCtx>>) => {
        ctx?.traceId && final.push(...(Array.isArray(ctx.traceId) ? ctx.traceId : [ctx.traceId]));
        return !!ctx?.traceId;
      };

      add_ctx(parentCtx);
      add_ctx(ctx) || add_ctx(defaultCtx);

      return {
        traceId: final.length === 1 ? final[0] : final
      };
    }
  );

export type ExtendLog = LogInstance & {
  EnvLevel: LogLevel;
};

const fileWriter = MainRuntime.isDev ? null : new LoggerFileWriter();
const writer = new ContextLoggerWriter(fileWriter ?? raw_console);

export const Log = <ExtendLog>createLog(level, writer, true);

// 正式版默认只记录 ERROR。更新状态写入同一日志，方便从版本卡片导出并排查。
export const UpdateLog = createLog(
  logLevelArg ? level : Math.min(level, LogLevel.INFO),
  writer,
  true
);

export function getLogFileNames(scope: "all" | "recent") {
  return listLogFiles(MainPathResolver.logDir, scope === "recent" ? 10 : undefined);
}

export async function exportLogFiles(files: string[], filePath: string) {
  if (fileWriter) {
    await new Promise<void>((resolve, reject) => {
      fileWriter.stream.write("", (error) => (error ? reject(error) : resolve()));
    });
  }
  await createLogArchive(MainPathResolver.logDir, files, filePath);
}

Log.ReplaceGlobalConsole();
Log.EnvLevel = level;
