import { gnomeSpotlight } from "@mahiru/app/inner/ui-native/gnome-shortcut";
import type { BrowserWindow } from "electron";

const mock = vi.hoisted(() => ({ run: vi.fn(), confirm: vi.fn() }));
vi.mock("node:child_process", () => ({
  execFile: Object.assign(vi.fn(), { [Symbol.for("nodejs.util.promisify.custom")]: mock.run })
}));
vi.mock("electron", () => ({
  app: { isPackaged: false, getAppPath: () => "/dev/Aira Music" },
  globalShortcut: {},
  dialog: { showMessageBox: mock.confirm }
}));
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
  vi.resetAllMocks();
  settings.clear();
  settings.set(list, "['/custom0/']");
  mock.confirm.mockResolvedValue({ response: 1 });
  mock.run.mockImplementation(
    async (tool: string, [op, schema = "", key, value = ""]: string[]) => {
      if (tool === "gdbus") throw new Error("Missing portal");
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

it("X11 和支持全局快捷键的会话不提供写入入口", async () => {
  vi.stubEnv("XDG_SESSION_TYPE", "x11");
  expect(await gnomeSpotlight(win, "check")).toBe("unavailable");
  expect(mock.run).not.toHaveBeenCalled();
  vi.stubEnv("XDG_SESSION_TYPE", "wayland");
  mock.run.mockResolvedValueOnce({ stdout: "(<uint32 1>,)" });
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
      detail: expect.stringContaining("'/dev/Aira Music' --spotlight")
    })
  );
  expect([...settings.values()]).toContain("'<Control><Shift>j'");
  expect(await gnomeSpotlight(win, { key: "F10", modifiers: ["meta"] })).toBe("saved");
  expect([...settings.values()]).toContain("'<Super>F10'");
  expect(writes().filter(([, args]) => args[2] === list)).toHaveLength(1);
  expect(settings.get(list)).toMatch(/^\['\/custom0\/',\s*'.+airamusic-spotlight\/'\]$/);
});
