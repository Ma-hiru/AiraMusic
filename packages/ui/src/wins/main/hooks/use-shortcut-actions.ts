import { useMemo } from "react";
import { useSetAtom } from "jotai";
import { playModalAtom } from "@/wins/main/atoms/layout";
import { playbackShortcut } from "@/common/player/view_rust";
import type { ShortcutAction } from "@/common/constants/shortcut";

/** 快捷键动作表：主窗口本地按键与其他窗口转发来的快捷键共用同一份实现 */
export function useShortcutActions() {
  const setPlayModal = useSetAtom(playModalAtom);

  return useMemo<Record<ShortcutAction, () => void>>(
    () => ({
      playToggle: () => playbackShortcut("playToggle"),
      prevTrack: () => playbackShortcut("prevTrack"),
      nextTrack: () => playbackShortcut("nextTrack"),
      volumeUp: () => playbackShortcut("volumeUp"),
      volumeDown: () => playbackShortcut("volumeDown"),
      muteToggle: () => playbackShortcut("muteToggle"),
      playModalToggle: () => setPlayModal((playModal) => !playModal)
    }),
    [setPlayModal]
  );
}
