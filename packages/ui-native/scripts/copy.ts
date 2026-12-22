import { join } from "node:path";
import { rm, mkdir, rename, copyFile } from "node:fs/promises";

const root = join(import.meta.dirname, "..");
const target = process.env["CARGO_TARGET_DIR"] || join(root, "target");
const binary = process.platform === "win32" ? "ui-native.exe" : "ui-native";
const executable =
  process.platform === "win32" ? "aira-music-ui-native.exe" : "aira-music-ui-native";
const dist = join(root, "dist");
const temporary = join(dist, `.${executable}.${process.pid}.tmp`);

await mkdir(dist, { recursive: true });
// 原地覆盖已运行过的可执行文件可能命中 macOS 缓存的旧签名。
try {
  await copyFile(join(target, "release", binary), temporary);
  await rename(temporary, join(dist, executable));
} finally {
  await rm(temporary, { force: true });
}
