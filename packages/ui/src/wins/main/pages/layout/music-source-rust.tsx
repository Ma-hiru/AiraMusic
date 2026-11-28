import { useSetAtom, useAtomValue } from "jotai";
import { memo, type FC, useMemo, useEffect } from "react";
import { useSettings } from "@/common/store/settings";
import { typingAtom } from "@/wins/main/atoms/layout";
import { RendererIPCMessageBus } from "@/common/lib/bus";
import { useWindowTitle } from "@/common/hooks/use-window-title";
import { RendererShortcutConstants } from "@/common/constants/shortcut";
import { useSpectrumActive } from "@/wins/main/hooks/use-spectrum-active";
import { fmModeAtom, intelligenceModeAtom } from "@/wins/main/atoms/track";
import { useMediaSession } from "@/wins/main/hooks/use-media-session-rust";
import { useShortcutActions } from "@/wins/main/hooks/use-shortcut-actions";
import { type ShortcutConfig, useKeyboardShortcut } from "@/common/hooks/use-keyboard-shortcut";
import {
  spectrumDataAtom,
  spectrumReadyAtom,
  spectrumOptionsAtom
} from "@/wins/main/atoms/spectrum";
import RendererPlayerHandle from "@/wins/main/lib/handle";

const MusicSource: FC<object> = () => {
  const player = RendererPlayerHandle.usePlayer();

  const setFmMode = useSetAtom(fmModeAtom);
  const setIntelligenceMode = useSetAtom(intelligenceModeAtom);
  useEffect(() => {
    setFmMode(player.mode === "fm");
    setIntelligenceMode(player.mode === "intelligence");
  }, [player.mode, setFmMode, setIntelligenceMode]);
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
    () =>
      RendererIPCMessageBus.listenShortcut((action) => {
        if (action === "playModalToggle") shortcutActions.playModalToggle();
      }),
    [shortcutActions]
  );
  // 禁 Tab 键
  useEffect(() => {
    const handler = (e: KeyboardEvent) => e.key === "Tab" && e.preventDefault();
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, []);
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
  const { fpsLimit, numBands } = spectrumOptions ?? {};
  const configuredFps = useSettings().performance.spectrumFps;
  useEffect(() => {
    if (!enable) return;
    let ready = false;
    // 帧回调复用同一块 Float32Array，绘制循环读取最新内容，避免频谱推动 React 逐帧渲染。
    const unsubscribe = player.subscribeSpectrum(
      numBands ?? 32,
      fpsLimit ?? configuredFps,
      (bands) => {
        if (!bands) {
          ready = false;
          setSpectrumData(null);
          setSpectrumReady(false);
        } else if (!ready) {
          ready = true;
          setSpectrumData({ bands });
          setSpectrumReady(true);
        }
      }
    );
    return () => {
      unsubscribe();
      setSpectrumData(null);
      setSpectrumReady(false);
    };
  }, [configuredFps, enable, fpsLimit, numBands, player, setSpectrumData, setSpectrumReady]);

  return null;
};

export default memo(MusicSource);
