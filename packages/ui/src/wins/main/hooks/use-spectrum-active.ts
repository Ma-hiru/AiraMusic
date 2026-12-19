import { useAtomValue } from "jotai";
import { useSettings } from "@/common/store/settings";
import { LyricMode, isTypographicMode } from "@/common/enum";
import { playModalAtom, playerLyricImmersiveAtom } from "@/wins/main/atoms/layout";

import { usePlayerViewVisible } from "./use-player-view-visible";

/** 分析和绘制共用同一个启用条件，未显示的页面不参与频谱更新 */
export function useSpectrumActive(isPlaying: boolean, view?: "bar" | "player") {
  const playModal = useAtomValue(playModalAtom);
  const immersed = useAtomValue(playerLyricImmersiveAtom);
  const { lyric, performance } = useSettings();
  const visible = usePlayerViewVisible(view);
  // 沉浸时停掉播放器画布及共用的频谱采集与分析，关闭播放页后底栏仍按原设置运行。
  const lyricsOnly =
    isTypographicMode(lyric.mode) || (lyric.mode !== LyricMode.Classic && immersed);
  const enabled = playModal ? performance.playerSpectrum && !lyricsOnly : performance.barSpectrum;
  return isPlaying && visible && enabled;
}
