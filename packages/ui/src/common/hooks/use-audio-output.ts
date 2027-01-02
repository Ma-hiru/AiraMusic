import { useState, useEffect, useCallback } from "react";
import { Log } from "@/common/lib/log";
import { MpvAudio } from "@/common/player/mpv";
import { RendererOutput } from "@/common/lib/output";
import { useLatestRef } from "@/common/hooks/use-latest-ref";
import { useListenable } from "@/common/hooks/use-listenable";
import type { PlayerAudio } from "@/common/player/backend";

import AppToast from "../components/display/toast";

const system = RendererOutput.DEFAULT_DEVICE_ID;

function currentOutput(audio: PlayerAudio) {
  if (audio instanceof MpvAudio) {
    return typeof audio.output === "object" ? audio.output.device : system;
  }
  return RendererOutput.currentID(audio.outputTarget);
}

async function nativeViews(audio: MpvAudio) {
  const devices = await audio.getOutputDevices();
  // 跟随系统与固定选择当前默认设备是两种行为。保留独立的 default 项，
  // 具体设备的 ID 则原样传回 Rust，不能拿 Chromium 的 sinkId 去匹配。
  return [
    RendererOutput.toView({ deviceId: system, label: "系统默认", groupId: "", isDefault: true }),
    ...devices.map(({ id, name }) =>
      RendererOutput.toView({ deviceId: id, label: name, groupId: "", isDefault: false })
    )
  ];
}

function reportFailure(error: unknown) {
  Log.error("useAudioOutput", error);
  AppToast.show({ type: "error", text: "切换音频设备失败" });
}

export function useAudioOutput(audio: PlayerAudio) {
  const output = useListenable(RendererOutput);
  const [views, setViews] = useState<RendererAudioOutputDeviceView[]>([]);
  const [selected, setSelected] = useState(() => currentOutput(audio));
  const selectedRef = useLatestRef(selected);

  const setDevice = useCallback(
    (view: string | RendererAudioOutputDeviceView) => {
      const id = typeof view === "string" ? view : view.deviceId;
      if (currentOutput(audio) === id) return;
      if (audio instanceof MpvAudio) {
        audio.setOutput(id === system ? "system" : { device: id });
        return;
      }
      setSelected(id);
    },
    [audio]
  );

  useEffect(() => {
    let active = true;
    // Chromium 仅负责通知设备热插拔，设备列表始终由真正的播放后端枚举。
    const devices = audio instanceof MpvAudio ? nativeViews(audio) : output.views();
    void devices
      .then((list) => {
        if (!active) return;
        setViews(list);
        if (!(audio instanceof MpvAudio) && !list.some((v) => v.deviceId === selectedRef.current)) {
          setSelected(system);
        }
      })
      .catch((error) => {
        if (active) Log.warn("useAudioOutput", "枚举输出设备失败", error);
      });
    return () => {
      active = false;
    };
  }, [audio, selectedRef, output, output._innerCount]);

  useEffect(() => {
    if (audio instanceof MpvAudio) {
      // 以服务端确认的结果通知设置窗口。拒绝命令后 MpvAudio 会先回滚，再派发事件。
      const sync = () => setSelected(currentOutput(audio));
      const off = audio.on("outputchange", sync);
      const offError = audio.on("commanderror", (error) => {
        if (error.method !== "setOutput") return;
        sync();
        reportFailure(error);
      });
      return () => {
        off();
        offError();
      };
    }
    const target = audio.outputTarget;
    if (output.currentID(target) === selected) return;
    const change = selected === system ? output.setDefault(target) : output.set(target, selected);
    void change.catch(reportFailure).finally(() => setSelected(output.currentID(target)));
  }, [audio, output, selected]);

  return { views, selected, setDevice };
}
