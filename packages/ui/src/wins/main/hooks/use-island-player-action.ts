import { useCallback } from "react";
import { NeteaseImageSize } from "@/common/enum";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { useHeart } from "@/common/hooks/use-heart";
import { RendererWindow } from "@/common/lib/window";
import { useSettings } from "@/common/store/settings";
import { RendererIPCMessageBus } from "@/common/lib/bus";
import { NeteaseNetworkImage } from "@/common/netease/models";
import { loadTrackChorusPositions } from "@/common/lib/track-chorus";
import { useUserTrackManager } from "@/common/hooks/use-user-track-manager";
import { openPlayListDisplay } from "@/wins/main/lib/open-play-list-display";
import type { MessageData } from "@mahiru/ipc/types";

type IslandTrackAction = Extract<
  MessageData<"bus_dispatch_player_action">,
  { type: "island-track" }
>;

/** 使用与迷你播放器相同的用户状态和辅助窗口。Native 仅发出操作意图。 */
export function useIslandPlayerAction() {
  const { nativeSpotlight } = useSettings().preference;
  const { heartManager } = useUserTrackManager();
  const { likedChange } = useHeart(heartManager);

  return useCallback(
    async (action: IslandTrackAction, track: NeteaseTrackModel) => {
      switch (action.kind) {
        case "heart":
          likedChange(track);
          return;
        case "queue":
          if (nativeSpotlight === false) return openPlayListDisplay();
          RendererIPC.NormalChannel.send("event_open_spotlight", undefined);
          return;
        case "comments":
          await RendererWindow.comment.reactReadyAwait();
          RendererIPCMessageBus.comment.deliver({ id: track.id, type: "track" });
          return;
        case "album":
          if (!(track.al?.id > 0)) return;
          await RendererWindow.display.reactReadyAwait();
          RendererIPCMessageBus.display.deliver({ id: track.al.id, type: "album" });
          return;
        case "artist": {
          const artist = track.ar?.find(({ id }) => id === action.artistID);
          if (!artist) return;
          await RendererWindow.display.reactReadyAwait();
          RendererIPCMessageBus.display.deliver({ id: artist.id, type: "artist" });
          return;
        }
        case "cover": {
          if (!track.al?.picUrl) return;
          const image = NeteaseNetworkImage.fromTrackCover(track).setSize(NeteaseImageSize.raw);
          await RendererWindow.image.reactReadyAwait();
          RendererIPCMessageBus.preview.deliver({ url: image.src, alt: image.alt });
          return;
        }
        case "request-chorus": {
          const points = await loadTrackChorusPositions(track.id, track.dt);
          // 异步回包携带原曲目 ID。主进程会丢弃切歌后才返回的副歌标记。
          RendererIPC.NormalChannel.send("event_dynamic_island_chorus", {
            trackId: track.id,
            points: points.slice(0, 64)
          });
        }
      }
    },
    [likedChange, nativeSpotlight]
  );
}
