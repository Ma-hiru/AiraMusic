import { EventEmitter } from "node:events";
import type { BrowserWindow } from "electron";

const mocks = vi.hoisted(() => ({
  store: new Map<string, unknown>(),
  revivers: new Map<string, () => unknown>(),
  window: null as unknown as FakeWindow,
  create: vi.fn()
}));

vi.mock("@/lib/log", () => ({ Log: { info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/window-preset", () => ({ MainWindowPreset: { main: {} } }));
vi.mock("@/lib/window-creator", () => ({ MainWindowCreator: { create: mocks.create } }));
vi.mock("@/lib/taskbar-cover", () => ({ MainTaskBarCoverPreview: { attach: vi.fn() } }));
vi.mock("@/lib/key-value-store", () => ({
  MainStoreForRenderer: {
    get: (key: string) => mocks.store.get(key),
    set: (key: string, value: unknown) => mocks.store.set(key, value)
  }
}));
vi.mock("@/lib/window-manager", () => ({
  MainWindowManager: {
    get: () => (mocks.window && !mocks.window.destroyed ? mocks.window : null),
    registerReviver: (_id: string, reviver: () => unknown) => mocks.revivers.set("main", reviver)
  }
}));

class FakeWindow extends EventEmitter {
  destroyed = false;
  visible = false;
  minimized = false;
  focused = false;

  show = vi.fn(() => {
    this.visible = true;
    this.emit("show");
  });
  focus = vi.fn(() => {
    this.focused = true;
  });
  hide = vi.fn(() => {
    this.visible = false;
    this.emit("hide");
  });
  isDestroyed = () => this.destroyed;
  isVisible = () => this.visible;
  isMinimized = () => this.minimized;
  destroy = vi.fn(() => {
    this.destroyed = true;
    this.emit("closed");
  });
}

let Lifecycle: typeof import("@mahiru/app/lib/window-lifecycle").MainWindowLifecycle;

/** 按上次会话的开关启动，返回创建出来的假窗口 */
function launch(memorySaveMode: boolean) {
  mocks.store.set("main.memorySaveMode", memorySaveMode);
  return Lifecycle.launch() as unknown as FakeWindow;
}

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  vi.useFakeTimers();
  mocks.store.clear();
  mocks.revivers.clear();
  mocks.window = null as unknown as FakeWindow;
  mocks.create.mockImplementation(() => (mocks.window = new FakeWindow()));
  Lifecycle = (await import("@mahiru/app/lib/window-lifecycle")).MainWindowLifecycle;
});

afterEach(() => {
  vi.useRealTimers();
});

it("隐藏 10 秒后释放主窗口", async () => {
  const win = launch(true);

  win.hide();
  await vi.advanceTimersByTimeAsync(9_999);
  expect(win.destroy).not.toHaveBeenCalled();

  await vi.advanceTimersByTimeAsync(1);
  expect(win.destroy).toHaveBeenCalledOnce();
  expect(Lifecycle.isReleased).toBe(true);
});

it("10 秒内重新显示则取消释放", async () => {
  const win = launch(true);

  win.hide();
  await vi.advanceTimersByTimeAsync(5_000);
  win.show();
  await vi.advanceTimersByTimeAsync(10_000);

  expect(win.destroy).not.toHaveBeenCalled();
  expect(Lifecycle.isReleased).toBe(false);
});

it("关闭省内存模式后隐藏不再释放", async () => {
  const win = launch(false);

  win.hide();
  await vi.advanceTimersByTimeAsync(10_000);

  expect(win.destroy).not.toHaveBeenCalled();
});

it("最小化的主窗口不会被释放", async () => {
  const win = launch(false);
  win.minimized = true;

  Lifecycle.setMemorySaveMode(true);
  await vi.advanceTimersByTimeAsync(10_000);

  expect(win.destroy).not.toHaveBeenCalled();
});

it("退出流程会取消待执行的释放", async () => {
  const win = launch(true);

  win.hide();
  Lifecycle.beginQuit();
  await vi.advanceTimersByTimeAsync(10_000);

  expect(win.destroy).not.toHaveBeenCalled();
});

it("释放后由重建函数重新创建并显示主窗口", async () => {
  const first = launch(true);
  first.hide();
  await vi.advanceTimersByTimeAsync(10_000);

  const reviver = mocks.revivers.get("main")!;
  const next = reviver() as FakeWindow;

  expect(next).not.toBe(first);
  expect(mocks.create).toHaveBeenCalledTimes(2);
  expect(Lifecycle.isReleased).toBe(false);
  expect(Lifecycle.isPreparing(next as unknown as BrowserWindow)).toBe(true);

  next.emit("ready-to-show");
  expect(Lifecycle.isPreparing(next as unknown as BrowserWindow)).toBe(false);
  expect(next.show).toHaveBeenCalledOnce();
  expect(next.focus).toHaveBeenCalledOnce();
});

it("省内存模式释放主窗口不触发退出流程", async () => {
  const closeHandler = vi.fn();
  Lifecycle.setCloseHandler(closeHandler);

  const win = launch(true);
  win.hide();
  await vi.advanceTimersByTimeAsync(10_000);

  expect(win.destroy).toHaveBeenCalledOnce();
  expect(closeHandler).not.toHaveBeenCalled();
});

it("非预期关闭仍触发退出流程", async () => {
  const closeHandler = vi.fn();
  Lifecycle.setCloseHandler(closeHandler);

  const win = launch(false);
  win.destroy();

  expect(closeHandler).toHaveBeenCalledOnce();
});
