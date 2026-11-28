import { Log } from "@/common/lib/log";
import { RendererZustandStoreCreator } from "@/common/lib/store";
import { defaultSettings } from "@/common/netease/models/netease-settings";
import type { NeteaseSettingsModel } from "@/common/netease/models";
import type { ShortcutBindingMap } from "@/common/constants/shortcut";

export const SettingsStoreInitializer =
  RendererZustandStoreCreator.createZustandInitializer<SettingsStoreType>((set, get) => {
    return {
      _settings: defaultSettings,
      updateSettings(settings) {
        const quality = settings.trackQuality.quality;
        const changed = get()._settings.trackQuality.quality !== quality;
        set((draft) => {
          draft._settings = settings;
        });
        if (changed && String(import.meta.env.APP_TEST) !== "true") {
          // 由修改设置的窗口直接同步，Zustand 跨窗口 rehydrate 不重复发送。
          void import("@/common/player")
            .then(({ getRendererPlayer }) => getRendererPlayer().setQuality(quality))
            .catch((error) => Log.warn("同步播放器音质", error));
        }
      },
      updateShortcuts(shortcuts) {
        set((draft) => {
          draft._settings.shortcuts = shortcuts;
        });
      }
    };
  });

export type SettingsStoreType = {
  _settings: NeteaseSettingsModel;
  updateSettings(settings: NeteaseSettingsModel): void;
  updateShortcuts(shortcuts: ShortcutBindingMap): void;
};
