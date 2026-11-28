import { Tray } from "electron";
import { MainPlayer, type NativePlayback } from "@/lib/player";

import { TrayUtils } from "./utils";

export class LinuxTray extends TrayUtils {
  private playerBus: Nullable<NativePlayback> = null;

  constructor(tray: Tray) {
    super(tray);

    const showMenu = (playerBus: Nullable<NativePlayback>) => {
      this.playerBus = playerBus;
      this.showRawMenu({
        setMenu: (menu) => tray.setContextMenu(menu),
        getData: () => this.playerBus
      });
    };

    showMenu(null);
    MainPlayer.subscribeTrack(showMenu);
  }
}
