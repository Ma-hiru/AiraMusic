import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { rmSync, statSync, mkdirSync, existsSync, readFileSync, writeFileSync } from "node:fs";

import config from "./config.json";

const scriptDir = import.meta.dirname;
const cacheDir = resolve(scriptDir, "../../.cache/mpv");
const configFile = join(scriptDir, "config.json");
const patches = ["pcm.patch", "paused-seek.patch"].map((file) => join(scriptDir, file));

const platforms = {
  darwin: {
    script: "build-mac.sh",
    artifacts: [["lib/libmpv.dylib"]]
  },
  linux: {
    script: "build-linux.sh",
    artifacts: [["lib/libmpv.so"]]
  },
  win32: {
    script: "build-window.ps1",
    artifacts: [["bin/mpv-2.dll", "bin/libmpv-2.dll"], ["lib/mpv.lib"]]
  }
};

function run(command: string, args: string[]) {
  const result = spawnSync(command, args, {
    env: { ...(process.env as any), GIT_TERMINAL_PROMPT: "0" },
    stdio: ["ignore", "inherit", "inherit"]
  });

  if (result.error) {
    throw new Error(`无法启动 ${command}：${result.error.message}`);
  }

  if (result.status !== 0) {
    throw new Error(`${command} 构建步骤失败（${result.signal ?? result.status}）`);
  }
}

function checkoutSource(directory: string, source: { url: string; revision: string }) {
  mkdirSync(directory, { recursive: true });
  if (!existsSync(join(directory, ".git"))) {
    run("git", ["init", "--quiet", directory]);
  }

  const gitArgs = ["-C", directory];
  const revision = spawnSync("git", [...gitArgs, "rev-parse", "--verify", "HEAD"], {
    encoding: "utf8"
  });
  if (revision.stdout?.trim() !== source.revision) {
    run("git", [...gitArgs, "fetch", "--no-tags", "--depth=1", source.url, source.revision]);
    run("git", [...gitArgs, "checkout", "--quiet", "--detach", "FETCH_HEAD"]);
  }
}

// libmpv 没有公开的音频帧回调。各平台在同一版本、同一个输出队列入口取样。
// 中断后缓存的源码可能已经打过补丁，反向检查通过才跳过，冲突则交给 git 报错。
function prepareMpv(directory: string) {
  checkoutSource(directory, config.mpv);
  const apply = ["-C", directory, "apply"];
  for (const patch of patches) {
    const patched = spawnSync("git", [...apply, "--check", "--reverse", patch]);
    if (patched.status !== 0) {
      run("git", [...apply, patch]);
    }
  }
}

function prepare() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log("用法：yarn workspace @mahiru/player build:mpv [--force]");
    console.log(`构建当前系统与架构的 libmpv，安装到 ${cacheDir}/install/<系统>-<架构>。`);
    return;
  }
  if (args.some((arg) => arg !== "--force")) {
    throw new Error(`未知参数：${args.join(" ")}`);
  }

  const { arch, platform } = process;
  if (
    (platform !== "darwin" && platform !== "linux" && platform !== "win32") ||
    (arch !== "arm64" && arch !== "x64")
  ) {
    throw new Error(`当前系统或架构不支持构建 libmpv：${platform}-${arch}`);
  }

  const target = `${platform}-${arch}`;
  const { script, artifacts } = platforms[platform];
  const scriptPath = join(scriptDir, script);
  const files = [...artifacts, ["include/mpv/client.h"], ["lib/pkgconfig/mpv.pc"]];
  const prefix = join(cacheDir, "install", target);
  const marker = join(prefix, ".build.json");
  const hash = createHash("sha256");
  for (const file of [configFile, ...patches, scriptPath, import.meta.filename]) {
    hash.update(readFileSync(file));
  }
  const configHash = hash.digest("hex");
  const cacheKey = configHash.slice(0, 16);
  const workDir = join(cacheDir, "build", target, cacheKey);
  const sourceDir = join(cacheDir, "source", target, cacheKey);
  const expectedMarker = JSON.stringify({ target, mpvCommit: config.mpv.revision, configHash });

  // 同一个目标只有一个进程能写入源码、构建目录和安装目录。不同目标可以独立构建。
  const lock = join(cacheDir, `${target}.lock`);
  mkdirSync(cacheDir, { recursive: true });
  try {
    mkdirSync(lock);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error(`${target} 已被构建进程锁定。确认该进程已退出后，可以删除 ${lock} 再重试。`);
    }
    throw error;
  }
  const unlock = () => rmSync(lock, { force: true, recursive: true });
  process.once("exit", unlock);
  process.once("SIGINT", () => process.exit(130));
  process.once("SIGTERM", () => process.exit(143));

  try {
    const force = args.includes("--force");
    const isArtifact = (file: string) => {
      const stat = statSync(join(prefix, file), { throwIfNoEntry: false });
      return stat?.isFile() && stat.size > 0;
    };
    const hasArtifacts = () => files.every((alternatives) => alternatives.some(isArtifact));

    if (
      !force &&
      hasArtifacts() &&
      existsSync(marker) &&
      readFileSync(marker, "utf8") === expectedMarker
    ) {
      console.log(`复用 ${target} 的 libmpv ${config.mpv.version}。`);
    } else {
      // 中断或失败时没有标记。重试会继续使用同一配置的编译中间产物。
      rmSync(marker, { force: true });
      if (force) {
        rmSync(workDir, { force: true, recursive: true });
      }
      mkdirSync(workDir, { recursive: true });
      console.log(`构建 ${target} 的 libmpv ${config.mpv.version}。`);

      if (platform === "linux") {
        // mpv-build 通过相对路径访问四份源码和静态依赖，使用各目标独立的构建目录。
        const helperDir = join(workDir, "mpv-build");
        checkoutSource(helperDir, config.linux.helper);
        prepareMpv(join(helperDir, "mpv"));
        checkoutSource(join(helperDir, "ffmpeg"), config.linux.ffmpeg);
        checkoutSource(join(helperDir, "libass"), config.libass);
        checkoutSource(join(helperDir, "libplacebo"), config.libplacebo);
        run("bash", [scriptPath, helperDir, prefix, ...config.mesonOptions]);
      } else {
        const mpvDir = join(sourceDir, "mpv");
        const mesonDir = join(workDir, "meson");
        prepareMpv(mpvDir);
        if (platform === "darwin") {
          run("bash", [scriptPath, mpvDir, mesonDir, prefix, arch, ...config.mesonOptions]);
        } else {
          run("pwsh", [
            "-NoProfile",
            "-NonInteractive",
            "-File",
            scriptPath,
            mpvDir,
            mesonDir,
            prefix,
            arch,
            configFile
          ]);
        }
      }

      if (!hasArtifacts()) {
        const missing = files.filter((alternatives) => !alternatives.some(isArtifact));
        throw new Error(
          `安装产物不完整，${prefix} 中缺少 ${missing.map((file) => file.join(" 或 ")).join("、")}`
        );
      }
      writeFileSync(marker, expectedMarker);
    }

    for (const alternatives of artifacts) {
      const file = alternatives.find(isArtifact);
      if (file) {
        console.log(join(prefix, file));
      }
    }
    console.log(`MPV_LIBRARY_DIR=${join(prefix, "lib")}`);
  } finally {
    unlock();
    process.removeListener("exit", unlock);
  }
}

try {
  prepare();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
