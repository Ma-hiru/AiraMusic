import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test, expect, onTestFinished } from "vitest";
import { rmSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";

// 在独立进程中使用临时工作目录，避免测试读写开发环境的 .cache/tasks。
function fixture(build: string) {
  const cwd = mkdtempSync(join(tmpdir(), "aira-prepare-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const path = (name: string) => join(cwd, name);
  writeFileSync(path("src.txt"), "v1");
  writeFileSync(path("build.cjs"), `const fs = require("node:fs");\n${build}`);
  const module = new URL("./run-if-changed.ts", import.meta.url);
  const script = `
    import { runIfChanged } from "${module.href}";
    await runIfChanged({name:"test", command:"node build.cjs", inputs:["src.txt"], outputs:["out.txt"]});
  `;
  const run = () =>
    spawnSync(process.execPath, ["--input-type=module", "--eval", script], {
      cwd,
      encoding: "utf8"
    });
  return { run, path };
}

test.each(["缺失", "为空"])("命令成功但产物%s时拒绝缓存，下次仍尝试构建", (state) => {
  const { run, path } = fixture(state === "为空" ? 'fs.writeFileSync("out.txt", "");' : "");
  for (let i = 0; i < 2; i++) {
    const result = run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("Missing or empty output");
    expect(existsSync(path(".cache/tasks/test.hash"))).toBe(false);
  }
});

test("构建期间修改的输入在下次生效，缓存命中后删除产物仍会重建", () => {
  const { run, path } = fixture(`
    fs.copyFileSync("src.txt", "out.txt");
    fs.writeFileSync("src.txt", "v2");
    fs.appendFileSync("runs.txt", "+");
  `);
  expect(run().status).toBe(0);
  expect(readFileSync(path("out.txt"), "utf8")).toBe("v1");
  expect(run().status).toBe(0);
  expect(readFileSync(path("out.txt"), "utf8")).toBe("v2");
  expect(run().status).toBe(0);
  expect(readFileSync(path("runs.txt"), "utf8")).toBe("++");
  rmSync(path("out.txt"));
  expect(run().status).toBe(0);
  expect(readFileSync(path("out.txt"), "utf8")).toBe("v2");
});
