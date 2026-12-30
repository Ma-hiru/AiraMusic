import { EventEmitter } from "node:events";
import { LinuxTray } from "@mahiru/app/lib/tray/linux";
import { Win32Tray } from "@mahiru/app/lib/tray/win32";
import type { Tray } from "electron";

const m = vi.hoisted(() => ({
  enabled: true,
  pending: false,
  open: vi.fn(),
  close: vi.fn(),
  cursor: vi.fn(),
  backend: vi.fn(),
  popup: vi.fn(),
  insert: vi.fn(),
  near: vi.fn(),
  displays: vi.fn(),
  toPhysical: vi.fn(),
  primary: vi.fn()
}));
vi.mock("electron", () => ({
  app: { commandLine: { getSwitchValue: m.backend } },
  screen: {
    getCursorScreenPoint: m.cursor,
    getAllDisplays: m.displays,
    dipToScreenPoint: m.toPhysical,
    getDisplayNearestPoint: m.near,
    getPrimaryDisplay: m.primary
  },
  MenuItem: class {
    constructor(opts: unknown) {
      Object.assign(this, opts);
    }
  },
  Menu: { buildFromTemplate: () => ({ popup: m.popup, insert: m.insert }) }
}));
vi.mock("@/inner/ui-native/panels", () => ({
  nativeWindowsEnabled: () => m.enabled,
  panelPending: () => m.pending,
  openPanel: m.open,
  closePanel: m.close
}));
vi.mock("@mahiru/ipc/main", () => ({ MainIPC: { MessageChannel: { listen: vi.fn() } } }));
vi.mock("@/lib/log", () => ({ Log: { debug: vi.fn() } }));
vi.mock("@/lib/handle", () => ({ MainHandle: {} }));
vi.mock("@/lib/window-manager", () => ({ MainWindowManager: { get: () => null } }));
vi.mock("@/lib/window-preset", () => ({ MainWindowPreset: {} }));
vi.mock("@/lib/window-creator", () => ({ MainWindowCreator: {} }));

function create() {
  const tray = Object.assign(new EventEmitter(), { setToolTip: vi.fn(), setContextMenu: vi.fn() });
  const menu = new LinuxTray(tray as unknown as Tray);
  return { tray, menu };
}
beforeEach(() => {
  vi.clearAllMocks();
  m.pending = false;
  m.enabled = true;
  m.open.mockResolvedValue(true);
  m.backend.mockReturnValue("x11");
  const bounds = { x: -1000, y: 0, width: 1000, height: 800 };
  m.displays.mockReturnValue([{ bounds }, { bounds: { ...bounds, x: 0 } }]);
  m.near.mockReturnValue({ bounds, workArea: bounds });
  m.primary.mockReturnValue({ bounds, workArea: bounds });
});
it("开关默认路径保留原有系统菜单，切换后动态加入面板入口", () => {
  m.enabled = false;
  const { menu, tray } = create();
  tray.emit("click");
  expect(m.open).not.toHaveBeenCalled();
  expect(m.insert).not.toHaveBeenCalled();
  m.enabled = true;
  menu.refresh();
  expect(m.insert).toHaveBeenCalledWith(0, expect.objectContaining({ label: "打开播放面板" }));
});
it("优先采用宿主的激活坐标，第二次激活关闭面板，不调用 Linux 缺失的 getBounds", () => {
  const { tray } = create();
  tray.emit("click", {}, undefined, { x: -150, y: 780 });
  expect(m.open).toHaveBeenCalledWith("tray", {
    x: 0.85,
    y: 0.97,
    above: true,
    x11_work_area: [0, 0, 0.5, 1],
    display_x: -500,
    display_y: 400
  });
  expect(m.cursor).not.toHaveBeenCalled();
  m.pending = true;
  tray.emit("click");
  expect(m.close).toHaveBeenCalledWith("tray");
});
it("副屏位于左上方时，相对整个桌面传递工作区，排除上下任务栏", () => {
  const bounds = { x: -1000, y: -200, width: 1000, height: 800 };
  m.displays.mockReturnValue([{ bounds }, { bounds: { ...bounds, x: 0, y: 0 } }]);
  m.near.mockReturnValue({ bounds, workArea: { ...bounds, y: -170, height: 730 } });
  create().tray.emit("click", {}, undefined, { x: -500, y: -190 });
  expect(m.open).toHaveBeenCalledWith(
    "tray",
    expect.objectContaining({
      x: 0.5,
      x11_work_area: [0, 0.03, 0.5, 0.76]
    })
  );
});
it("仅提供菜单的 Wayland 宿主可以直接打开面板，无需读取全局指针", () => {
  m.backend.mockReturnValue("wayland");
  create();
  m.insert.mock.calls[0]![1].click();
  expect(m.open).toHaveBeenCalledWith(
    "tray",
    expect.objectContaining({ x: 1, y: 0, above: false })
  );
  expect(m.cursor).not.toHaveBeenCalled();
});
it("X11 能使用指针定位，打开失败回退系统菜单", async () => {
  m.cursor.mockReturnValue({ x: -200, y: 4 });
  m.open.mockResolvedValueOnce(false);
  const { tray } = create();
  tray.emit("click");
  await Promise.resolve();
  expect(m.open).toHaveBeenCalledWith("tray", expect.objectContaining({ x: 0.8, above: false }));
  expect(m.popup).toHaveBeenCalledOnce();
});

it("Windows 混合 DPI 下按物理中心选屏，保留任务栏上方的相对锚点", () => {
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  try {
    const bounds = { x: 1920, y: 0, width: 1280, height: 720 };
    m.near.mockReturnValue({ bounds, scaleFactor: 1.5, workArea: { ...bounds, height: 680 } });
    m.toPhysical.mockReturnValue({ x: 2880, y: 540 });
    const tray = Object.assign(new EventEmitter(), {
      setToolTip: vi.fn(),
      getBounds: () => ({ x: 2868, y: 684, width: 24, height: 24 })
    });
    new Win32Tray(tray as unknown as Tray);
    tray.emit("right-click");
    expect(m.toPhysical).toHaveBeenCalledWith({ x: 2560, y: 360 });
    expect(m.open).toHaveBeenCalledWith("tray", {
      x: 0.75,
      y: 1,
      above: true,
      display_x: 1920,
      display_y: 360
    });
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});
