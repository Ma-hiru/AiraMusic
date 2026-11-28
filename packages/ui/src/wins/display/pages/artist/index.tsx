import { memo, useRef, type FC } from "react";
import { useLocation } from "react-router-dom";
import { useListenable } from "@/common/hooks/use-listenable";
import { RoutePath, RoutePathDisplay } from "@/common/routes";
import { RendererPlayerView } from "@/common/player/view_rust";
import { playlistMarkId } from "@/common/utils/playlist-mark-id";
import { useRouterActive } from "@/common/hooks/use-router-active";
import { useUserTrackManager } from "@/common/hooks/use-user-track-manager";
import { useTrackAddToPlaylist } from "@/common/hooks/use-track-add-to-playlist";
import { useDisplayTitleRegister } from "@/wins/display/hooks/use-display-title";
import { useDisplayPageAction } from "@/wins/display/hooks/use-display-page-action";
import { useArtistOrAlbumDisplayJump } from "@/wins/display/hooks/use-artist-or-album-display-jump";
import { usePlayerChangeActionForPlaylistFromDisplay } from "@/wins/display/hooks/use-player-change-action-for-playlist-from-display";
import Artist, { type ArtistRef } from "@/common/components/page/artist-switch";

const ArtistDisplay: FC<object> = () => {
  const location = useLocation();
  const artistRef = useRef<ArtistRef>(null);
  const trackMetaBus = useListenable(RendererPlayerView.trackMeta);
  const routerActive = useRouterActive(RoutePathDisplay, "artist");
  const { heartManager, playableManager } = useUserTrackManager();
  const { id } = RoutePath.parseQuery<{ id: number }>(location, RoutePathDisplay.artist);
  const {
    addTrackToPlaylistLast,
    addTrackToPlaylistNext,
    openTrackComment,
    onAddList,
    onReplace,
    onTrackPlay
  } = usePlayerChangeActionForPlaylistFromDisplay({
    getTracks: () => artistRef.current?.artist?.hotTracks ?? [],
    sourceID: id!,
    sourceType: "other",
    detailType: "artist",
    markId: playlistMarkId({ type: "artist", id })
  });
  const { jumpAlbumDisplay, jumpArtistDisplay } = useArtistOrAlbumDisplayJump({
    currentArtistID: artistRef.current?.artist?.id
  });
  const { onPageAction } = useDisplayPageAction({
    type: "artist",
    id: id!
  });
  const { setTitle } = useDisplayTitleRegister("artist", "创作者");
  const { addTrackToPlaylist } = useTrackAddToPlaylist();

  return (
    <Artist
      ref={artistRef}
      id={id!}
      className="display-container pb-0!"
      pageActionType="enter"
      heartManager={heartManager}
      routerActive={routerActive}
      openComment={openTrackComment}
      playableManager={playableManager}
      addTrackToPlaylist={addTrackToPlaylist}
      addToPlaylistLast={addTrackToPlaylistLast}
      addToPlaylistNext={addTrackToPlaylistNext}
      activeTrackID={trackMetaBus.data?.track?.id}
      onAddList={onAddList}
      onClick={onTrackPlay}
      onReplace={onReplace}
      onPageAction={onPageAction}
      onClickAlbum={jumpAlbumDisplay}
      onClickArtist={jumpArtistDisplay}
      onDataLoaded={(artist) => {
        if (!artist) return;
        setTitle(artist.name);
      }}
    />
  );
};

export default memo(ArtistDisplay);
