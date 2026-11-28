import { useCallback } from "react";
import { getRendererPlayer } from "@/common/player";
import { RendererWindow } from "@/common/lib/window";
import { RendererIPCMessageBus } from "@/common/lib/bus";
import { useListenable } from "@/common/hooks/use-listenable";
import { playlistAction, RendererPlayerView } from "@/common/player/view_rust";
import { useArtistOrAlbumDisplayJump } from "@/wins/display/hooks/use-artist-or-album-display-jump";
import DisplayPlayListProgress from "@/wins/display/components/play-list-progress";
import type { PlayListQueueProps } from "@/common/components/page/play-list";

/** 队列顺序和当前位置来自同一个 WS 状态，窗口打开即可读取当前快照。 */
export function useDisplayPlayList(active = true, onJumpPage?: NormalFunc): PlayListQueueProps {
  const player = getRendererPlayer();
  const queue = useListenable(player.playlist, !active);
  const trackMetaBus = useListenable(RendererPlayerView.trackMeta, !active);
  const { jumpAlbumDisplay, jumpArtistDisplay } = useArtistOrAlbumDisplayJump();

  const onPlay = useCallback<PlayListQueueProps["onPlay"]>((track) => {
    playlistAction({ type: "playTrack", trackID: track.id });
  }, []);
  const onClickAlbum = useCallback(
    (id: number) => {
      jumpAlbumDisplay(id);
      onJumpPage?.();
    },
    [jumpAlbumDisplay, onJumpPage]
  );
  const onClickArtist = useCallback(
    (id: number) => {
      jumpArtistDisplay(id);
      onJumpPage?.();
    },
    [jumpArtistDisplay, onJumpPage]
  );
  const openComment = useCallback<PlayListQueueProps["openComment"]>(async (track) => {
    await RendererWindow.comment.reactReadyAwait();
    RendererIPCMessageBus.comment.deliver({ type: "track", id: track.id });
  }, []);
  const addToPlaylistLast = useCallback<PlayListQueueProps["addToPlaylistLast"]>((track) => {
    playlistAction({
      type: "addToPlaylistLast",
      sourceType: track.sourceName,
      sourceID: track.sourceID,
      trackID: track.id
    });
  }, []);
  const addToPlaylistNext = useCallback<PlayListQueueProps["addToPlaylistNext"]>((track) => {
    playlistAction({
      type: "addToPlaylistNext",
      sourceType: track.sourceName,
      sourceID: track.sourceID,
      trackID: track.id
    });
  }, []);

  return {
    tracks: active ? queue.list() : [],
    activeTrack: player.current.track,
    activeIndex: queue.pos(),
    status: trackMetaBus.data?.status ?? "idle",
    progress: <DisplayPlayListProgress active={active} />,
    active,
    onPlay,
    onClickAlbum,
    onClickArtist,
    openComment,
    addToPlaylistLast,
    addToPlaylistNext
  };
}
