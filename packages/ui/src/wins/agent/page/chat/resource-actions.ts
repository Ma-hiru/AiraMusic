import { RendererWindow } from "@/common/lib/window";
import { RendererIPCMessageBus } from "@/common/lib/bus";
import { runPlaylistAction } from "@/common/player/view_rust";
import { resolveAiraResourceAction } from "@/wins/agent/lib/rich-content";
import {
  NeteaseServicesAlbum,
  NeteaseServicesArtist,
  NeteaseServicesPlaylist
} from "@/common/netease/services";
import AppToast from "@/common/components/display/toast";
import type { AiraResourceAction, AiraResourceReference } from "@/wins/agent/lib/rich-content";

const resourceLabels = {
  album: "专辑",
  artist: "歌手",
  playlist: "歌单",
  track: "歌曲"
} as const;

function ensureResourceID(id: number) {
  if (!Number.isSafeInteger(id) || id <= 0) throw new TypeError("资源 ID 无效");
}

async function openResource(resource: AiraResourceReference) {
  if (resource.kind === "track") {
    await runPlaylistAction({ type: "playTrack", trackID: resource.id });
    return;
  }

  await RendererWindow.display.reactReadyAwait();
  if (resource.kind === "playlist") {
    RendererIPCMessageBus.display.deliver({
      id: resource.id,
      source: "normal",
      type: "playlist"
    });
    return;
  }

  RendererIPCMessageBus.display.deliver({ type: resource.kind, id: resource.id });
}

async function getResourceTracks(resource: AiraResourceReference) {
  switch (resource.kind) {
    case "track":
      return {
        allIDs: [resource.id],
        sourceID: 0,
        sourceType: "other" as const
      };
    case "album": {
      const album = await NeteaseServicesAlbum.id(resource.id);
      return {
        allIDs: album.tracks.map((track) => track.id),
        sourceID: resource.id,
        sourceType: "album" as const
      };
    }
    case "playlist": {
      const playlist = await NeteaseServicesPlaylist.id(resource.id);
      return {
        allIDs: playlist.trackIds,
        sourceID: resource.id,
        sourceType: "playlist" as const
      };
    }
    case "artist": {
      const artist = await NeteaseServicesArtist.id(resource.id);
      return {
        allIDs: artist.hotTracks.map((track) => track.id),
        sourceID: resource.id,
        sourceType: "other" as const
      };
    }
  }
}

export async function runAiraResourceAction(
  resource: AiraResourceReference,
  requestedAction?: AiraResourceAction
) {
  ensureResourceID(resource.id);
  const action = requestedAction ?? resolveAiraResourceAction(resource);

  try {
    if (action === "open") {
      await openResource(resource);
      return;
    }

    if (resource.kind === "track") {
      await runPlaylistAction(
        action === "play"
          ? { type: "playTrack", trackID: resource.id }
          : {
              type: "addToPlaylistNext",
              trackID: resource.id,
              sourceID: 0,
              sourceType: "other"
            }
      );
      if (action === "queue") {
        AppToast.show({ type: "success", text: "已加入下一首" });
      }
      return;
    }

    const tracks = await getResourceTracks(resource);
    const firstID = tracks.allIDs[0];
    if (!firstID) throw new Error(`${resourceLabels[resource.kind]}中没有可用歌曲`);

    if (action === "play") {
      await runPlaylistAction({
        ...tracks,
        type: "replacePlaylistAndPlay",
        trackID: firstID,
        trackIdx: 0
      });
      return;
    }

    await runPlaylistAction({
      ...tracks,
      type: "addListToPlaylistEnd"
    });
    AppToast.show({ type: "success", text: `已将${resourceLabels[resource.kind]}加入队列` });
  } catch (error) {
    AppToast.show({
      type: "error",
      text: error instanceof Error ? error.message : "资源操作失败"
    });
    throw error;
  }
}

export function getAiraResourceLabel(kind: AiraResourceReference["kind"]) {
  return resourceLabels[kind];
}
