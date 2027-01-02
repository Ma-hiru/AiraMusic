import { join, delimiter } from "node:path";
import { execFileSync } from "node:child_process";

// 这里的 cargo run/test 执行的是 target 下的工具和测试，并不处在打包目录内。
// 显式指定项目构建的 libmpv，防止 pkg-config 选中系统同名但没有 PCM 扩展的版本。
const prefix = join(
  import.meta.dirname,
  "../.cache/mpv/install",
  `${process.platform}-${process.arch}`
);
const lib = join(prefix, "lib");
process.env["MPV_LIBRARY_DIR"] = lib;
if (process.platform === "win32") {
  process.env["PATH"] = [join(prefix, "bin"), process.env["PATH"]].join(delimiter);
} else if (process.platform === "linux") {
  process.env["LD_LIBRARY_PATH"] = [lib, process.env["LD_LIBRARY_PATH"]]
    .filter(Boolean)
    .join(delimiter);
}

execFileSync("cargo", process.argv.slice(2), { stdio: "inherit" });
