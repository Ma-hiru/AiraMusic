import { fileURLToPath } from "node:url";
import { rmSync, existsSync, renameSync, mkdtempSync, copyFileSync } from "node:fs";
import path from "node:path";

const __dirname = fileURLToPath(new URL(".", import.meta.url));

const artifactName =
  process.platform === "win32"
    ? "native.dll"
    : process.platform === "darwin"
      ? "libnative.dylib"
      : "libnative.so";

const source = path.join(__dirname, "..", "target", "release", artifactName);
const target = path.join(__dirname, "..", "index.node");

if (!existsSync(source)) {
  throw new Error(`Cargo artifact not found: ${source}`);
}

// 不能原地覆盖可能仍被 Electron 映射的 dylib，macOS 可能继续对旧 inode 使用原有代码签名。
// 新文件写完整后再换入固定路径，重启或打包时会打开新的文件。
const tempDir = mkdtempSync(path.join(path.dirname(target), ".native-build-"));
try {
  const staged = path.join(tempDir, path.basename(target));
  copyFileSync(source, staged);
  renameSync(staged, target);
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
console.log(`Copied ${source} -> ${target}`);
