import { Tray } from "electron";
import { debounce } from "lodash-es";
import { Log } from "@/lib/log";
import { MainWindowManager } from "@/lib/window-manager";

import { TrayUtils } from "./utils";

export class Win32Tray extends TrayUtils {
  constructor(tray: Tray) {
    super(tray);
    const showMenu = () =>
      this.customMenuVisible
        ? this.hideCustomMenu(MainWindowManager.get("tray"))
        : this.showCustomMenu(tray, MainWindowManager.get("tray"));
    const showMenuDebounced = debounce(showMenu, 300);
    tray.addListener("click", () => {
      Log.debug("tray", "click");
      showMenuDebounced();
    });
    tray.addListener("double-click", () => {
      Log.debug("tray", "double-click");
      showMenuDebounced.cancel();
      this.hideCustomMenu(MainWindowManager.get("tray"));
      MainWindowManager.checkAndShow("main");
      MainWindowManager.get("miniplayer")?.hide();
    });
    tray.addListener("right-click", () => {
      Log.debug("tray", "right-click");
      showMenuDebounced.cancel();
      showMenu();
    });
  }
}
