import { tmpdir } from "node:os";
import { join } from "node:path";
import { rmSync, existsSync, utimesSync, mkdtempSync } from "node:fs";
import { gnomeSpotlight, listenGnomeSpotlight } from "@mahiru/app/inner/ui-native/gnome-shortcut";
import type { BrowserWindow } from "electron";

const mock = vi.hoisted(() => ({ run: vi.fn(), confirm: vi.fn() }));
vi.mock("node:child_process", () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for("nodejs.util.promisify.custom")]: mock.run })
}));
vi.mock("electron", () => ({
  globalShortcut: {},
  dialog: { showMessageBox: mock.confirm }
}));
vi.mock("@/lib/log", () => ({ Log: { warn: vi.fn() } }));
vi.mock("@/lib/runtime", () => ({ MainRuntime: { linuxDesktop: "gnome" } }));

const win = { isDestroyed: () => false } as BrowserWindow;
const binding = { key: "J", modifiers: ["ctrl", "shift"] } satisfies Parameters<
  typeof gnomeSpotlight
>[1];
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
const list = "custom-keybindings";
const other = "/custom0/";
const settings = new Map<string, string>();
const writes = () => mock.run.mock.calls.filter(([, args]) => args[0] === "set");

beforeEach(() => {
  Object.defineProperty(process, "platform", { value: "linux" });
  vi.stubEnv("XDG_SESSION_TYPE", "wayland");
  vi.stubEnv("WAYLAND_DISPLAY", undefined);
  vi.stubEnv("XDG_RUNTIME_DIR", "/run/user/1000");
  vi.resetAllMocks();
  settings.clear();
  settings.set(list, "['/custom0/']");
  mock.confirm.mockResolvedValue({ response: 1 });
  mock.run.mockImplementation(
    async (tool: string, [op, schema = "", key, value = ""]: string[]) => {
      expect(tool).toBe("gsettings");
      const id = schema.split(":")[1] ?? "";
      if (op === "set") settings.set(id + key, value.replaceAll('"', "'"));
      return { stdout: settings.get(id + key) ?? "''", stderr: "" };
    }
  );
});
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  vi.unstubAllEnvs();
});

it("X11 和缺少运行目录的会话不提供写入入口", async () => {
  vi.stubEnv("XDG_SESSION_TYPE", "x11");
  expect(await gnomeSpotlight(win, "check")).toBe("unavailable");
  expect(mock.run).not.toHaveBeenCalled();
  vi.stubEnv("XDG_SESSION_TYPE", "wayland");
  vi.stubEnv("XDG_RUNTIME_DIR", undefined);
  expect(await gnomeSpotlight(win, binding)).toBe("unavailable");
  expect(mock.confirm).not.toHaveBeenCalled();
});

it("探测、无效组合与取消确认都不写入", async () => {
  expect(await gnomeSpotlight(win, "check")).toBe("available");
  expect(await gnomeSpotlight(win, { key: "J" })).toHaveProperty("error");
  expect(mock.confirm).not.toHaveBeenCalled();
  mock.confirm.mockResolvedValueOnce({ response: 0 });
  expect(await gnomeSpotlight(win, binding)).toBe("cancelled");
  expect(writes()).toHaveLength(0);
});

it("遇到等价的已有组合或无法识别的列表时保护原配置", async () => {
  settings.set(other + "binding", "'<Shift><Primary>j'");
  expect(await gnomeSpotlight(win, binding)).toHaveProperty("error");
  settings.set(list, "invalid");
  expect(await gnomeSpotlight(win, binding)).toHaveProperty("error");
  expect(writes()).toHaveLength(0);
});

it("确认后保留其他条目，重复写入只更新专属快捷键", async () => {
  expect(await gnomeSpotlight(win, binding)).toBe("saved");
  expect(mock.confirm).toHaveBeenCalledWith(
    win,
    expect.objectContaining({
      defaultId: 0,
      detail: expect.stringContaining("/usr/bin/touch -c -- '/run/user/1000/airamusic-spotlight'")
    })
  );
  expect([...settings.values()]).toContain("'<Control><Shift>j'");
  expect(await gnomeSpotlight(win, { key: "F10", modifiers: ["meta"] })).toBe("saved");
  expect([...settings.values()]).toContain("'<Super>F10'");
  expect(writes().filter(([, args]) => args[2] === list)).toHaveLength(1);
  expect(settings.get(list)).toMatch(/^\['\/custom0\/',\s*'.+airamusic-spotlight\/'\]$/);
});

it.runIf(process.platform === "linux")("监听时间戳变化，不读取内容，退出清理文件", async () => {
  const dir = mkdtempSync(join(tmpdir(), "aira-gnome-"));
  vi.stubEnv("XDG_RUNTIME_DIR", dir);
  const file = join(dir, "airamusic-spotlight");
  const open = vi.fn();
  const stop = listenGnomeSpotlight(open);
  try {
    expect(open).not.toHaveBeenCalled();
    utimesSync(file, 1, 1);
    await vi.waitFor(() => expect(open).toHaveBeenCalled());
  } finally {
    stop?.();
    const removed = !existsSync(file);
    rmSync(dir, { recursive: true, force: true });
    expect(removed).toBe(true);
  }
});

it("引导只读检查，已有新命令不再提示，设置页仍可手动写入", async () => {
  expect(await gnomeSpotlight(win, "suggest")).toBe("available");
  expect(mock.confirm).not.toHaveBeenCalled();
  expect(writes()).toHaveLength(0);
  expect(await gnomeSpotlight(win, binding)).toBe("saved");
  expect(await gnomeSpotlight(win, "suggest")).toBe("saved");
  expect(await gnomeSpotlight(win, "check")).toBe("available");
  expect(mock.confirm).toHaveBeenCalledOnce();
  const key = [...settings.keys()].find((k) => k.endsWith("/command"))!;
  settings.set(key, "'electron --spotlight'");
  expect(await gnomeSpotlight(win, "suggest")).toBe("available");
});
