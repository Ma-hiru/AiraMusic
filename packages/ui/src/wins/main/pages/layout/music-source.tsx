import { memo, type FC, useMemo, useEffect } from "react";
import { useStore, useSetAtom, useAtomValue } from "jotai";
import { MpvAudio } from "@/common/player/mpv";
import { useSettings } from "@/common/store/settings";
import { RendererIPCMessageBus } from "@/common/lib/bus";
import { useRoamMode } from "@/wins/main/hooks/use-roam-mode";
import { useWindowTitle } from "@/common/hooks/use-window-title";
import { typingAtom, playModalAtom } from "@/wins/main/atoms/layout";
import { useMediaSession } from "@/wins/main/hooks/use-media-session";
import { useSpectrumHandle } from "@/common/hooks/use-spectrum-handle";
import { RendererShortcutConstants } from "@/common/constants/shortcut";
import { useSpectrumActive } from "@/wins/main/hooks/use-spectrum-active";
import { useSpectrumWorker } from "@/wins/main/hooks/use-spectrum-worker";
import { useShortcutActions } from "@/wins/main/hooks/use-shortcut-actions";
import { useIntelligenceMode } from "@/wins/main/hooks/use-intelligence-mode";
import { type ShortcutConfig, useKeyboardShortcut } from "@/common/hooks/use-keyboard-shortcut";
import {
  spectrumDataAtom,
  spectrumReadyAtom,
  spectrumOptionsAtom
} from "@/wins/main/atoms/spectrum";
import RendererPlayerHandle from "@/wins/main/lib/handle";

const MusicSource: FC<object> = () => {
  const player = RendererPlayerHandle.usePlayer();
  const store = useStore();

  // 处理漫游模式
  useRoamMode();
  // 处理心动模式
  useIntelligenceMode();
  // 注册窗口标题
  useWindowTitle(player.current.track?.detail);
  // 注册局部键盘快捷键（绑定可在设置中自定义）
  const typing = useAtomValue(typingAtom);
  const shortcuts = useSettings().shortcuts;
  const shortcutActions = useShortcutActions();
  const shortcutConfigs = useMemo<ShortcutConfig[]>(
    () =>
      RendererShortcutConstants.actions.map((action) => ({
        ...shortcuts[action],
        description: RendererShortcutConstants.actionLabels[action],
        callback: shortcutActions[action]
      })),
    [shortcutActions, shortcuts]
  );
  useKeyboardShortcut(shortcutConfigs, { enabled: !typing, ignoreEditable: true });
  // 执行其他窗口（歌词、迷你播放器、托盘等）转发过来的快捷键
  useEffect(
    () => RendererIPCMessageBus.listenShortcut((action) => shortcutActions[action]?.()),
    [shortcutActions]
  );
  // 全屏播放页里的歌曲详情和歌词控件需要原生 Tab 导航。
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === "Tab" && !store.get(playModalAtom)) event.preventDefault();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [store]);
  // 注册 Media Session API
  useMediaSession({
    play: () => player.audio.play(),
    pause: () => player.audio.pause(),
    lastTrack: () => player.playlist.last(true),
    nextTrack: () => player.playlist.next(true),
    seekForward: (gap) => (player.audio.currentTime += gap),
    seekBackward: (gap) => (player.audio.currentTime -= gap),
    seekTo: (time) => (player.audio.currentTime = time),
    changeTime: (time) => (player.audio.currentTime = time)
  });
  // 注册频谱
  const setSpectrumData = useSetAtom(spectrumDataAtom);
  const setSpectrumReady = useSetAtom(spectrumReadyAtom);
  const spectrumOptions = useAtomValue(spectrumOptionsAtom);
  const enable = useSpectrumActive(player.playing);
  const options = {
    fftSize: 2048,
    numBands: 32,
    withPeaks: false,
    ...spectrumOptions
  };
  // 两个 Hook 调用顺序固定，仅选中的后端会启动采集，避免重复执行 FFT。
  const native = player.audio instanceof MpvAudio;
  const mpv = useSpectrumHandle(native && enable && !!spectrumOptions, options);
  const web = useSpectrumWorker(native ? null : player.audio, !native && enable, options);
  const isReady = native ? mpv.isReady : web.isReady;
  const spectrumData = native ? mpv.spectrumData : web.spectrumData.current;
  useEffect(() => {
    setSpectrumData(spectrumData);
    setSpectrumReady(isReady);
  }, [isReady, setSpectrumData, setSpectrumReady, spectrumData]);

  return null;
};

export default memo(MusicSource);
