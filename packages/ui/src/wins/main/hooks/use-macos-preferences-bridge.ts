import { useEffect } from "react";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { RendererDevice } from "@/common/lib/device";
import { useSettings } from "@/common/store/settings";

/** 平台只查一次，避免每次设置变化都走一次 invoke */
const platform = RendererDevice.platform;

/**
 * 把 macOS 界面偏好同步给主进程。设置本身仍由 settings store 持久化。
 */
export function useMacOSPreferencesBridge() {
  const {
    dockCoverEnabled,
    trayCapsuleWidth,
    trayCapsuleEnabled,
    dynamicIslandEnabled,
    dynamicIslandPreferBuiltIn,
    dynamicIslandTrackNotification
  } = useSettings().preference;

  useEffect(() => {
    void platform.then((value) => {
      if (value !== "darwin") return;
      RendererIPC.NormalChannel.send("event_tray_capsule", {
        enabled: trayCapsuleEnabled,
        width: trayCapsuleWidth
      });
    });
  }, [trayCapsuleEnabled, trayCapsuleWidth]);

  useEffect(() => {
    void platform.then((value) => {
      if (value !== "darwin") return;
      RendererIPC.NormalChannel.send("event_dock_cover", dockCoverEnabled);
    });
  }, [dockCoverEnabled]);

  useEffect(() => {
    void platform.then((value) => {
      if (value !== "darwin") return;
      RendererIPC.NormalChannel.send("event_dynamic_island", {
        enabled: dynamicIslandEnabled,
        preferBuiltIn: dynamicIslandPreferBuiltIn,
        trackNotification: dynamicIslandTrackNotification
      });
    });
  }, [dynamicIslandEnabled, dynamicIslandPreferBuiltIn, dynamicIslandTrackNotification]);
}
