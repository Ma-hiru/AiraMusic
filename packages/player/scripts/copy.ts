import { execFileSync } from "node:child_process";
import { join, dirname, basename } from "node:path";
import {
  rmSync,
  chmodSync,
  lstatSync,
  renameSync,
  mkdtempSync,
  readdirSync,
  copyFileSync,
  readFileSync,
  realpathSync
} from "node:fs";

const root = join(import.meta.dirname, "..");
const target = process.env["CARGO_TARGET_DIR"] || join(root, "target");
const prefix = join(root, ".cache/mpv/install", `${process.platform}-${process.arch}`);
const suffix = process.platform === "win32" ? ".exe" : "";
const binary = join(target, "release", "player" + suffix);
const executable = "aira-music-player" + suffix;
const dist = join(root, "dist");

// macOS 的 libmpv 记录了编译机上的安装路径，FFmpeg 等还会间接加载其他 Homebrew 库。
// 逐层收集到同一目录，只修改副本。每个文件以自身为基准查找依赖，移动整个目录后仍可运行。
function bundleMac(directory: string) {
  const sources = new Map([[executable, binary]]);
  for (const [name, source] of sources) {
    const file = join(directory, name);
    copyFileSync(source, file);
    chmodSync(file, 0o755);
    const isLibrary = name !== executable;
    const args = isLibrary ? ["-id", "@loader_path/" + name] : [];
    // otool 的首行为文件名，dylib 还多一行自身的 install name。
    const lines = execFileSync("otool", ["-L", file], { encoding: "utf8" }).split("\n");
    for (const line of lines.slice(isLibrary ? 2 : 1)) {
      const dep = line.trim().split(" (compatibility version")[0];
      if (!dep || dep.startsWith("/System/") || dep.startsWith("/usr/lib/")) continue;
      const lib = basename(dep);
      const path = realpathSync(dep.replace(/^@(rpath|loader_path)\//, dirname(source) + "/"));
      if (sources.has(lib) && sources.get(lib) !== path) throw new Error(`动态库名称冲突：${lib}`);
      sources.set(lib, path);
      args.push("-change", dep, "@loader_path/" + lib);
    }
    if (args.length) execFileSync("install_name_tool", [...args, file], { stdio: "pipe" });
    execFileSync("codesign", ["--force", "--sign", "-", file], { stdio: "pipe" });
  }
}

// macOS 对新拷贝的每个动态库都可能重新校验。即便只改动 TS 或 Rust，
// 重新发布整套 FFmpeg 依赖也会让下一次启动多等十几秒。比较的是重写路径、
// 签名后的最终文件，依赖增删或内容变化时仍按整组替换，避免混用新旧库。
function reuseMacLibraries(directory: string) {
  if (!lstatSync(dist, { throwIfNoEntry: false })?.isDirectory()) return false;
  const files = readdirSync(directory);
  const previousFiles = new Set(readdirSync(dist));
  if (files.length !== previousFiles.size || !previousFiles.has(executable)) return false;
  const unchanged = (name: string) => {
    const previous = join(dist, name);
    const stat = lstatSync(previous, { throwIfNoEntry: false });
    if (!stat?.isFile() || (stat.mode & 0o777) !== 0o755) return false;
    return readFileSync(previous).equals(readFileSync(join(directory, name)));
  };
  if (!files.every((name) => name === executable || unchanged(name))) return false;
  if (!unchanged(executable)) renameSync(join(directory, executable), join(dist, executable));
  return true;
}

// 先完成整组文件的复制和签名，再替换旧目录，防止原地覆盖仍被使用的可执行文件。
const temp = mkdtempSync(join(root, ".cache/player-"));
try {
  if (process.platform === "darwin") {
    bundleMac(temp);
  } else {
    copyFileSync(binary, join(temp, executable));
    if (process.platform === "win32") {
      const bin = join(prefix, "bin");
      const dll = readdirSync(bin).find((name) => /^(lib)?mpv-2\.dll$/i.test(name));
      if (!dll) throw new Error("找不到 libmpv DLL");
      copyFileSync(join(bin, dll), join(temp, dll));
    } else {
      copyFileSync(join(prefix, "lib/libmpv.so"), join(temp, "libmpv.so.2"));
    }
  }
  chmodSync(temp, 0o755);
  if (process.platform !== "darwin" || !reuseMacLibraries(temp)) {
    rmSync(dist, { recursive: true, force: true });
    renameSync(temp, dist);
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
