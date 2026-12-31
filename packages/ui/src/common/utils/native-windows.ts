import type { NormalEventMaps } from "@mahiru/ipc/types";
import type { NeteaseSettingsModel } from "@/common/netease/models";

/** Web 入口和主进程使用同一组有效开关。旧版仅保存总开关，子项缺失时沿用它。 */
export function nativeWindows(
  preference: NeteaseSettingsModel["preference"]
): NormalEventMaps["event_native_windows"] {
  const enabled = preference.nativeWindows === true;
  return {
    lyric: enabled && preference.nativeDesktopLyrics !== false,
    mini: enabled && preference.nativeMiniPlayer !== false,
    tray: enabled && preference.nativeTray !== false,
    radio: enabled && preference.nativeRadio !== false
  };
}
