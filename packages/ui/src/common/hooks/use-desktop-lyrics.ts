import { useState, useEffect, useCallback } from "react";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { RendererWindow } from "@/common/lib/window";
import { useSettings } from "@/common/store/settings";
import { nativeWindows } from "@/common/utils/native-windows";

import { useListenable } from "./use-listenable";

let pending: undefined | Promise<void>;
export function toggleDesktopLyrics(native: boolean, visible: boolean) {
  if (pending) return pending;
  const toggle = async () => {
    const win = RendererWindow.lyric;
    if (visible) {
      await RendererIPC.NormalChannel.send("invoke_native_panel", "close-lyric");
      return;
    }
    if (win.isShow) {
      win.close();
      return;
    }
    if (win.opened) {
      win.show();
      return;
    }
    if (
      native &&
      (await RendererIPC.NormalChannel.send("invoke_native_panel", "lyric").catch(() => false))
    )
      return;
    await win.reactReadyAwait();
  };
  pending = toggle().finally(() => {
    pending = undefined;
  });
  return pending;
}
export function useDesktopLyrics() {
  const enabled = nativeWindows(useSettings().preference).lyric;
  const win = useListenable(RendererWindow.lyric);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!enabled) {
      setVisible(false);
      return;
    }
    let snapshot = true;
    const unsubscribe = RendererIPC.MessageChannel.listen(
      "message_deliver_native_panel",
      "process",
      (msg) => {
        if (msg.type !== "state") return;
        snapshot = false;
        setVisible(!!msg.lyric);
      }
    );
    const readVisibility = async () => {
      const value = await RendererIPC.NormalChannel.send(
        "invoke_native_panel",
        "lyric-visible"
      ).catch(() => false);
      if (snapshot) setVisible(value);
    };
    void readVisibility();
    return () => {
      snapshot = false;
      unsubscribe();
    };
  }, [enabled]);
  return {
    active: visible || win.isShow,
    toggle: useCallback(() => toggleDesktopLyrics(enabled, visible), [enabled, visible])
  };
}
