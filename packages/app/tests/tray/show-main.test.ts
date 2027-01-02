import { MainWindowManager } from "@mahiru/app/lib/window-manager";
import type { BrowserWindow } from "electron";

const activate = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ app: { focus: activate } }));
vi.mock("@/lib/log", () => ({ Log: {} }));
vi.mock("@mahiru/ipc/main", () => ({ MainIPC: {} }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it.each([
  { minimized: false, visible: false },
  { minimized: false, visible: true },
  { minimized: true, visible: false }
])("托盘打开主窗口时恢复并聚焦 $minimized / $visible", ({ visible, minimized }) => {
  const main = {
    isMinimized: () => minimized,
    isVisible: () => visible,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn()
  };
  const get = vi.spyOn(MainWindowManager, "get").mockReturnValue(main as unknown as BrowserWindow);
  MainWindowManager.showMainFromTray();
  expect(get).toHaveBeenCalledExactlyOnceWith("main");
  if (process.platform === "darwin") {
    expect(activate).toHaveBeenCalledExactlyOnceWith({ steal: true });
    expect(activate).toHaveBeenCalledBefore(main.focus);
  } else expect(activate).not.toHaveBeenCalled();
  expect(main.restore).toHaveBeenCalledTimes(Number(minimized));
  expect(main.show).toHaveBeenCalledTimes(Number(!visible));
  if (!visible) expect(main.show).toHaveBeenCalledBefore(main.focus);
  expect(main.focus).toHaveBeenCalledOnce();
});

it("主窗口不存在时不激活应用", () => {
  vi.spyOn(MainWindowManager, "get").mockReturnValue(null);
  MainWindowManager.showMainFromTray();
  expect(activate).not.toHaveBeenCalled();
});
