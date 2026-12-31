import { useEffect } from "react";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { useSettings } from "@/common/store/settings";
import { nativeWindows } from "@/common/utils/native-windows";
import { RendererShortcutConstants } from "@/common/constants/shortcut";
import { useUINativeAvailable } from "@/common/hooks/use-ui-native-available";
import AppToast from "@/common/components/display/toast";
import type RendererPlayerAudio from "@/common/player/audio";

export function useNativeBridge(
  audio: Pick<RendererPlayerAudio, "muted" | "volume" | "addEventListener" | "removeEventListener">
) {
  const { shortcuts, preference } = useSettings();
  const available = useUINativeAvailable();
  const { mini, tray, lyric, radio } = nativeWindows(preference);
  useEffect(() => {
    RendererIPC.NormalChannel.send("event_native_windows", { lyric, mini, tray, radio });
  }, [lyric, mini, tray, radio]);
  const notifications = preference.nativeNotifications !== false;
  const spotlight = preference.nativeSpotlight !== false;
  useEffect(() => {
    RendererIPC.NormalChannel.send("event_native_notifications", notifications);
  }, [notifications]);
  const binding = shortcuts.spotlight ?? RendererShortcutConstants.spotlight;
  useEffect(() => {
    RendererIPC.NormalChannel.send("event_native_spotlight", spotlight);
  }, [spotlight]);
  useEffect(() => {
    if (!spotlight || !available) return;
    void RendererIPC.NormalChannel.send("invoke_spotlight_shortcut", binding)
      .then((error) => {
        if (error) AppToast.show({ type: "error", text: "Aira Spotlight · " + error });
      })
      .catch(() => AppToast.show({ type: "error", text: "无法注册 Aira Spotlight 快捷键" }));
  }, [available, binding, spotlight]);
  useEffect(() => {
    // 监听最终输出，覆盖快捷键、拖动滑块和静音。初始化恢复的音量不弹提示。
    let previous = audio.muted ? 0 : audio.volume;
    const changed = () => {
      const level = audio.muted ? 0 : audio.volume;
      if (level === previous) return;
      previous = level;
      RendererIPC.NormalChannel.send("event_native_osd", {
        icon: level ? "Volume" : "Muted",
        text: level ? "音量 " + Math.round(level * 100) + "%" : "已静音",
        level,
        durationMs: 1100
      });
    };
    audio.addEventListener("volumechange", changed);
    return () => audio.removeEventListener("volumechange", changed);
  }, [audio]);
}
