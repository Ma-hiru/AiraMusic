import { useAtom, useSetAtom, useAtomValue } from "jotai";
import { useRef, useState, useEffect, useCallback } from "react";
import { Log } from "@/common/lib/log";
import { useSettings } from "@/common/store/settings";
import { usePageJump } from "@/wins/main/hooks/use-page-jump";
import { NeteaseServicesLyric } from "@/common/netease/services";
import { usePlayerViewVisible } from "@/wins/main/hooks/use-player-view-visible";
import { playModalAtom, playerLyricImmersiveAtom } from "@/wins/main/atoms/layout";
import AppToast from "@/common/components/display/toast";
import RendererPlayerHandle from "@/wins/main/lib/handle";
import type { LyricClockRef } from "@/common/components/display/lyric-shared/use-lyric-clock";

import { useLyricFrames } from "./use-lyric-frames";

export function usePlayerLyrics() {
  const open = useAtomValue(playModalAtom);
  const [immersed, setImmersed] = useAtom(playerLyricImmersiveAtom);
  const [showList, setShowList] = useState(false);
  useEffect(() => {
    if (!open) setImmersed(false);
  }, [open, setImmersed]);
  useEffect(() => () => setImmersed(false), [setImmersed]);
  const player = RendererPlayerHandle.usePlayer();
  const { audio, current } = player;
  const { lyric, track } = current;
  const trackId = track?.id;
  const visible = usePlayerViewVisible("player");
  const ref = useRef<LyricClockRef>(null);
  const setPlayModal = useSetAtom(playModalAtom);
  const { jumpArtistPage } = usePageJump();
  const { preference } = useSettings();
  const [restoringTrackId, setRestoringTrackId] = useState<number>();

  const sync = useCallback(
    (snap = false, reveal = false) => {
      ref.current?.sync(audio.instance.currentTime * 1000, snap && reveal);
    },
    [audio]
  );

  useLyricFrames(audio, visible, lyric, trackId, sync);

  const locate = useCallback(
    (time: number) => {
      audio.seekExact(time / 1000);
      sync(true, true);
    },
    [audio, sync]
  );

  const seek = useCallback(
    (time: number) => {
      locate(time);
      if (audio.paused) audio.play();
    },
    [audio, locate]
  );

  const hold = useCallback(() => {
    // 只有拖动期间由这里暂停的音频才允许恢复。换歌、卸载时不能把上一首的播放意图带到下一首。
    if (audio.paused) return;
    audio.pause();
    return () => {
      if (player.current.track?.id === trackId && audio.paused) audio.play();
    };
  }, [audio, player, trackId]);

  const openArtist = useCallback(
    (artistId: number) => {
      const navigation = jumpArtistPage(artistId);
      if (!preference.defaultUseDisplayWindow) setPlayModal(false);
      return navigation;
    },
    [jumpArtistPage, preference.defaultUseDisplayWindow, setPlayModal]
  );

  const restoreOriginal = useCallback(async () => {
    if (
      trackId === undefined ||
      trackId === restoringTrackId ||
      player.current.track?.id !== trackId
    )
      return;
    setRestoringTrackId(trackId);
    try {
      NeteaseServicesLyric.excludeExtraTTML(trackId);
      await player.reloadLyric();
    } catch (error) {
      AppToast.show({ text: "恢复原始歌词失败", type: "error" });
      Log.error(error);
    } finally {
      setRestoringTrackId((restoring) => (restoring === trackId ? undefined : restoring));
    }
  }, [player, restoringTrackId, trackId]);

  const restore = trackId !== undefined && lyric?.isLocalTTML && lyric.id === trackId && (
    <button
      className="cursor-pointer text-xs text-ink/80 underline underline-offset-4 hover:text-ink disabled:cursor-wait"
      type="button"
      disabled={restoringTrackId === trackId}
      onClick={restoreOriginal}>
      {restoringTrackId === trackId ? "正在恢复…" : "恢复原始歌词"}
    </button>
  );
  return {
    trackId,
    immersed,
    restore,
    hold,
    locate,
    controls: { immersed, setImmersed, showList, setShowList },
    lyrics: {
      ref,
      lyric,
      showList,
      rmActive: current.rmActive,
      tlActive: current.tlActive,
      noteActive: current.noteActive,
      tlLanguages: player.activeTranslationLanguages,
      onWordClick: seek,
      onArtistClick: openArtist
    }
  };
}
