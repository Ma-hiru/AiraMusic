import { useRef, useCallback } from "react";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { NeteaseAPITrack } from "@/common/netease/api";
import type { NeteaseTrackRecord } from "@/common/netease/models";

type TrackLikeSource = {
  checkPoint: number;
  ids: Record<number, boolean>;
};

export interface HeartManager {
  get TrackLikedSource(): Optional<TrackLikeSource>;
  set TrackLikedSource(source: Optional<TrackLikeSource>);
  onLikedSynced: NormalFunc;
}

export function useHeart(manager: Optional<HeartManager>) {
  const managerRef = useRef(manager);
  managerRef.current = manager;

  const checkLiked = useCallback((track?: NeteaseTrackModel) => {
    if (!track) return false;
    const manager = managerRef.current;
    if (!manager) return false;
    const source = manager.TrackLikedSource;
    if (!source) return false;
    return Boolean(source.ids[track.id]);
  }, []);

  const likedChange = useCallback(
    (track?: NeteaseTrackModel | NeteaseTrackRecord) => {
      if (!track) return;
      const manager = managerRef.current;
      if (!manager) return;
      const source = manager.TrackLikedSource;
      if (!source) return;

      const isLiked = checkLiked("detail" in track ? track.detail : track);
      manager.TrackLikedSource = {
        ids: {
          ...source.ids,
          [track.id]: !isLiked
        },
        checkPoint: Date.now()
      };

      NeteaseAPITrack.star({
        id: track.id,
        like: !isLiked
      })
        .then((result) => {
          // 红心 UI 是乐观更新；系统反馈必须等待服务端确认，失败仍沿用原有资料重同步。
          if (result.code !== 200) throw new Error("收藏失败");
          RendererIPC.NormalChannel.send("event_native_osd", {
            icon: isLiked ? "Unheart" : "Heart",
            text: isLiked ? "已取消喜欢" : "已添加到我喜欢"
          });
        })
        .catch(() =>
          RendererIPC.NormalChannel.send("event_native_osd", { text: "喜欢状态更新失败" })
        )
        .finally(() => {
          manager.onLikedSynced();
        });

      return isLiked;
    },
    [checkLiked]
  );

  return {
    checkLiked,
    likedChange
  };
}
