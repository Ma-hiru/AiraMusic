import { runIfChanged } from "./run-if-changed.ts";

// 这里运行时可能还没有 node_modules，只使用 Node 内置模块。
// 工作区与根 package.json 的 packages/* 一致，避免把 Rust target、mpv 缓存里的清单算进来。
await runIfChanged({
  name: "install",
  inputs: [
    "yarn.lock",
    ".yarnrc.yml",
    "package.json",
    "packages/*/package.json",
    ".yarn/patches/**/*"
  ],
  outputs: [
    "node_modules/.yarn-state.yml",
    "node_modules/tsx/package.json",
    "node_modules/npm-run-all/package.json"
  ],
  command: "yarn install --immutable"
});

const exe = process.platform === "win32" ? ".exe" : "";
const waveProgress = [
  "packages/wasm/crates/wave-progress/Cargo.toml",
  "packages/wasm/crates/wave-progress/src/**/*"
];
const declarations = ["tsconfig.base.json", "types/**/*.ts"];

function build(name: string, inputs: string[], outputs: string[], shared: string[] = []) {
  const dir = `packages/${name}/`;
  return runIfChanged({
    name: `build-${name}`,
    command: `yarn build:${name}`,
    inputs: [
      "package.json",
      "yarn.lock",
      ...shared,
      ...["package.json", ...inputs].map((path) => dir + path)
    ],
    outputs: outputs.map((path) => dir + path)
  });
}

// 与 build:bin 保持相同的并行度。只追踪编译输入，ts-rs 生成的文件作为产物检查，
// 避免第一次导出类型后，下次启动又把它们当成源码变化。
const rust = ["Cargo.toml", "Cargo.lock", ".cargo/*.toml", "build.rs", "src/**/*", "scripts/*.ts"];
const rustWithTypes = [...rust, "tsconfig.json", "index.ts"];

await Promise.all([
  build(
    "wasm",
    rust,
    ["pkg/wasm.js", "pkg/wasm.d.ts", "pkg/wasm_bg.wasm", "pkg/wasm_bg.wasm.d.ts"],
    waveProgress
  ),
  build(
    "native",
    [...rustWithTypes, "api.ts"],
    ["index.node", "dist-types/index.d.ts", "dist-types/api.d.ts"],
    [...declarations, ...waveProgress]
  ),
  build("store", ["go.mod", "go.sum", "**/*.go"], [`dist/aira-music-cache${exe}`]),
  build(
    "agent",
    [...rustWithTypes, "browser.ts", "src-ts/**/*.ts"],
    [`aira-music-agent${exe}`, "dist/index.d.ts", "dist/browser.d.ts", "generated/*.ts"],
    declarations
  ),
  build(
    "player",
    [
      ...rustWithTypes,
      "api.ts",
      "crates/*/Cargo.{toml,lock}",
      "crates/*/build.rs",
      "crates/*/src/**/*",
      "crates/service/examples/export_types.rs",
      "scripts/mpv/**/*"
    ],
    [
      `dist/aira-music-player${exe}`,
      process.platform === "win32"
        ? "dist/*mpv-2.dll"
        : process.platform === "darwin"
          ? "dist/*.dylib"
          : "dist/libmpv.so.2",
      "dist-types/index.d.ts",
      "dist-types/api.d.ts",
      "bindings/*.ts"
    ],
    [...declarations, "packages/wasm/crates/spectrum/Cargo.toml", "packages/wasm/src/spectrum/**/*"]
  ),
  build(
    "ui-native",
    rustWithTypes,
    [`dist/aira-music-ui-native${exe}`, "dist/index.d.ts", "bindings/*.ts"],
    ["tsconfig.base.json", ...waveProgress, "packages/app/assets/logo.svg"]
  )
]);
