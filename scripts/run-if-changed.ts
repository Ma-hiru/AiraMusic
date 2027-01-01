import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import {
  rmSync,
  globSync,
  statSync,
  mkdirSync,
  existsSync,
  readFileSync,
  writeFileSync
} from "node:fs";

export interface TaskOptions {
  name: string;
  command: string;
  inputs: string[];
  outputs: string[];
  onBeforeChanged?: (
    options: TaskOptions,
    inputHash: string,
    outputStamp: Nullable<string>
  ) => boolean;
}

export async function runIfChanged(task: TaskOptions): Promise<"changed" | "unchanged"> {
  const cacheDir = ".cache/tasks";
  const cacheFile = `${cacheDir}/${task.name}.hash`;

  // 构建期间源码可能继续变化。只记录启动时的输入，下次才能识别尚未编译的修改。
  const inputHash = optionsHash(task) + inputFilesHash(task);
  const stamp = outputStamp(task);
  const lastHash = existsSync(cacheFile) ? readFileSync(cacheFile, "utf8") : null;

  if (stamp !== null && lastHash === inputHash + stamp) {
    console.log(`[${task.name}] Unchanged`);
    return "unchanged";
  }
  if (task.onBeforeChanged?.(task, inputHash, stamp) !== false) {
    console.log(`[${task.name}] Changed`);
    // 避免构建失败后保留旧的成功记录
    rmSync(cacheFile, { force: true });
    await run(task.command, task.name);
    // 命令退出码为 0 也可能缺少产物，例如复制目标路径与当前平台不符
    const built = outputStamp(task);
    if (built === null) {
      throw new Error(
        `[${task.name}] Missing or empty output after build. Expected: ${task.outputs.join(", ")}`
      );
    }
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(cacheFile, inputHash + built);
  }

  return "changed";
}

function optionsHash({ inputs, command, outputs }: TaskOptions) {
  const hasher = createHash("sha256");
  hasher.update(
    JSON.stringify({
      command,
      inputs,
      outputs,
      platform: process.platform,
      arch: process.arch,
      nodeVersion: process.version
    })
  );
  return hasher.digest("hex");
}

function inputFilesHash({ inputs }: TaskOptions) {
  const hasher = createHash("sha256");

  [
    ...new Set(
      globSync(inputs, {
        exclude: ["**/node_modules", "**/target", "**/dist", "**/.git"]
      })
    )
  ]
    .filter((path) => statSync(path).isFile())
    .sort()
    .forEach((file) => {
      const contentHash = createHash("sha256").update(readFileSync(file)).digest("hex");
      hasher.update(JSON.stringify([file, contentHash]));
    });

  return hasher.digest("hex");
}

// 只检查产物清单和文件元数据，避免每次启动都读取完整的二进制文件
function outputStamp({ outputs }: TaskOptions) {
  const files = [];
  for (const pattern of outputs) {
    const matches = globSync(pattern).sort();
    if (!matches.length) return null;
    for (const path of matches) {
      const stat = statSync(path);
      if (!stat.isFile() || !stat.size) return null;
      files.push([path, stat.size, stat.mtimeMs]);
    }
  }
  return JSON.stringify(files);
}

function run(command: string, name: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(command, { shell: true, stdio: "inherit" });
    child.once("error", reject);
    child.once("close", (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`[${name}] ${command} failed (${signal ?? code})`));
    });
  });
}
