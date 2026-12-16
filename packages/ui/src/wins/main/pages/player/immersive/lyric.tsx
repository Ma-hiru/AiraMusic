import { useSetAtom } from "jotai";
import { memo, useRef, type FC, useState, useCallback } from "react";
import { Log } from "@/common/lib/log";
import { useSettings } from "@/common/store/settings";
import { playModalAtom } from "@/wins/main/atoms/layout";
import { usePageJump } from "@/wins/main/hooks/use-page-jump";
import { NeteaseServicesLyric } from "@/common/netease/services";
import { usePlayerViewVisible } from "@/wins/main/hooks/use-player-view-visible";
import AppToast from "@/common/components/display/toast";
import RendererPlayerHandle from "@/wins/main/lib/handle";
import LyricTrace from "@/common/components/display/lyric-trace";
import LyricFlow, {
  type LyricFlowRef,
  type LyricFlowProps
} from "@/common/components/display/lyric-flow";
import type { LyricAppearanceSettings } from "@/common/netease/models";

import { useLyricFrames } from "../shared/use-lyric-frames";

type LyricProps = Pick<LyricFlowProps, "showList" | "showSource"> & {
  showRestore: boolean;
  appearance: LyricAppearanceSettings;
};

const Lyric: FC<LyricProps> = ({ showList, appearance, showSource, showRestore }) => {
  const player = RendererPlayerHandle.usePlayer();
  const { audio, current } = player;
  const { lyric, track } = current;
  const trackId = track?.id;
  const visible = usePlayerViewVisible("player");
  const ref = useRef<LyricFlowRef>(null);
  const setPlayModal = useSetAtom(playModalAtom);
  const { jumpArtistPage } = usePageJump();
  const { preference } = useSettings();
  const [restoringTrackId, setRestoringTrackId] = useState<number>();

  const sync = useCallback(
    (snap = false, revealCurrent = false) => {
      const view = ref.current;
      if (!view) return;
      // HTMLAudioElement 是绝对时间来源。每帧读取它，暂停、缓冲和变速时都不会积累偏差。
      view.setCurrentTime(audio.instance.currentTime * 1000);
      if (snap) view.calcLayout(revealCurrent);
      else view.update(0);
    },
    [audio]
  );

  useLyricFrames(audio, visible, lyric, trackId, sync);

  const seek = useCallback(
    (time: number) => {
      audio.seekExact(time / 1000);
      sync(true, true);
      if (audio.paused) audio.play();
    },
    [audio, sync]
  );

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

  return (
    <LyricFlow
      ref={ref}
      className="size-full"
      lyric={lyric}
      showList={showList}
      font={appearance.font}
      showSource={showSource}
      rmActive={current.rmActive}
      tlActive={current.tlActive}
      noteActive={current.noteActive}
      highlight={appearance.highlight}
      nextAlign={appearance.nextAlign}
      playing={visible && player.playing}
      tlLanguages={player.activeTranslationLanguages}
      decoration={appearance.showTrace ? LyricTrace : undefined}
      onWordClick={seek}
      onArtistClick={openArtist}>
      {showRestore && trackId !== undefined && lyric?.isLocalTTML && lyric.id === trackId && (
        <button
          className="cursor-pointer text-xs text-ink/80 underline underline-offset-4 transition-colors hover:text-ink disabled:cursor-wait disabled:opacity-60"
          type="button"
          disabled={restoringTrackId === trackId}
          onClick={restoreOriginal}>
          {restoringTrackId === trackId ? "正在恢复…" : "恢复原始歌词"}
        </button>
      )}
    </LyricFlow>
  );
};

export default memo(Lyric);
