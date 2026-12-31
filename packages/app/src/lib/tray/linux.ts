import { app, screen, MenuItem, type Menu, type Tray, type Point, type Rectangle } from "electron";
import { MainIPC } from "@mahiru/ipc/main";
import { nativeWindowsEnabled } from "@/inner/ui-native/panels";
import type { MessageData } from "@mahiru/ipc/types";

import { TrayUtils } from "./utils";

// GPUI 在 X11 下拿到的是横跨多个显示器的根窗口。用相对边界传递工作区，
// 避免假定 Electron 与 XWayland 使用相同的缩放或桌面原点。
function x11WorkArea(area: Rectangle): [number, number, number, number] {
  const screens = screen.getAllDisplays().map((display) => display.bounds);
  const left = Math.min(...screens.map((b) => b.x));
  const top = Math.min(...screens.map((b) => b.y));
  const width = Math.max(...screens.map((b) => b.x + b.width)) - left;
  const height = Math.max(...screens.map((b) => b.y + b.height)) - top;
  if (!(width > 0 && height > 0)) return [0, 0, 1, 1];
  return [
    (area.x - left) / width,
    (area.y - top) / height,
    (area.x + area.width - left) / width,
    (area.y + area.height - top) / height
  ];
}

// StatusNotifierItem 激活事件的坐标可能为空。Linux 没有 Tray.getBounds，
// 原生 Wayland 也不能查询全局鼠标位置，只让合成器决定实际放置位置。
function trayAnchor(bounds?: Rectangle, position?: Point) {
  let point: Point | undefined;
  if (bounds && bounds.width > 0 && bounds.height > 0) {
    point = {
      x: Math.round(bounds.x + bounds.width / 2),
      y: Math.round(bounds.y + bounds.height / 2)
    };
  } else if (position && (position.x !== 0 || position.y !== 0)) point = position;
  if (!point) {
    const backend = app.commandLine.getSwitchValue("ozone-platform");
    const wayland =
      backend === "wayland" ||
      (backend !== "x11" &&
        (process.env["XDG_SESSION_TYPE"] === "wayland" || !!process.env["WAYLAND_DISPLAY"]));
    if (!wayland) {
      try {
        point = screen.getCursorScreenPoint();
      } catch {
        /* 无全局指针的宿主使用主屏 */
      }
    }
  }
  const display = point ? screen.getDisplayNearestPoint(point) : screen.getPrimaryDisplay();
  const area = display.workArea;
  const above = !!point && point.y > area.y + area.height / 2;
  const edge = (bounds?.height ?? 0) / 2 + 4;
  return {
    x: point ? (point.x - area.x) / Math.max(1, area.width) : 1,
    y: point ? (point.y + (above ? -edge : edge) - area.y) / Math.max(1, area.height) : 0,
    above,
    x11_work_area: x11WorkArea(area),
    display_x: display.bounds.x + display.bounds.width * 0.5,
    display_y: display.bounds.y + display.bounds.height * 0.5
  };
}

export class LinuxTray extends TrayUtils {
  private playerBus: Nullable<MessageData<"bus_deliver_track_meta">> = null;

  refresh = () => {};
  constructor(tray: Tray) {
    super(tray);

    let fallback: Menu | undefined;
    const open = (bounds?: Rectangle, position?: Point) => {
      if (!nativeWindowsEnabled("tray")) return;
      if (this.customMenuVisible) return this.hideCustomMenu(null);
      this.showNativeMenu(trayAnchor(bounds, position), () => fallback?.popup());
    };
    tray.on("click", (_, bounds, position) => open(bounds, position));
    const showMenu = (playerBus: Nullable<MessageData<"bus_deliver_track_meta">>) => {
      this.playerBus = playerBus;
      this.showRawMenu({
        setMenu: (menu) => {
          fallback = menu;
          // 部分 StatusNotifier 宿主只显示系统菜单，不会派发左键事件。
          if (nativeWindowsEnabled("tray"))
            menu.insert(0, new MenuItem({ label: "打开播放面板", click: () => open() }));
          tray.setContextMenu(menu);
        },
        getData: () => this.playerBus
      });
    };

    MainIPC.MessageChannel.listen("bus_deliver_track_meta", showMenu);

    this.refresh = () => showMenu(this.playerBus);
    this.refresh();
  }
}
