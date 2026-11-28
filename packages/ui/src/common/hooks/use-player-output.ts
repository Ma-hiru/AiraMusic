import { useMemo, useState, useEffect, useCallback } from "react";
import { Log } from "@/common/lib/log";
import { getRendererPlayer } from "@/common/player";
import { RendererOutput } from "@/common/lib/output";
import AppToast from "@/common/components/display/toast";
import type { PlayerDevice } from "@mahiru/player/browser";

import { useListenable } from "./use-listenable";

export function usePlayerOutput(active: boolean) {
  const player = useListenable(getRendererPlayer(), !active);
  const [devices, setDevices] = useState<PlayerDevice[]>([]);
  useEffect(() => {
    if (!active) return;
    let current = true;
    let loading = false;
    const refresh = async () => {
      if (loading) return;
      loading = true;
      try {
        const list = await player.devices();
        if (current) setDevices(list);
      } catch (error) {
        if (current) Log.debug("播放器输出设备", error);
      } finally {
        loading = false;
      }
    };
    void refresh();
    const timer = window.setInterval(refresh, 5000);
    return () => {
      current = false;
      window.clearInterval(timer);
    };
  }, [active, player]);

  const output = useMemo(
    () => ({
      selected: player.selectedDeviceId ?? RendererOutput.DEFAULT_DEVICE_ID,
      views: [
        { deviceId: RendererOutput.DEFAULT_DEVICE_ID, displayName: "系统默认" },
        ...devices.map((device) => ({ deviceId: device.id, displayName: device.name }))
      ]
    }),
    [devices, player.selectedDeviceId]
  );
  const updateOutput = useCallback(
    (id: string) => {
      void player.setDevice(id === RendererOutput.DEFAULT_DEVICE_ID ? null : id).catch((error) => {
        AppToast.show({
          type: "error",
          text: error instanceof Error ? error.message : "更换输出设备失败"
        });
      });
    },
    [player]
  );
  return { output, updateOutput };
}
