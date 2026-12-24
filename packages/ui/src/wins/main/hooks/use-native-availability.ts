import { useRef, useEffect, useCallback } from "react";
import { Log } from "@/common/lib/log";
import { RendererIdle } from "@/common/lib/idle";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { NeteaseTrack, type NeteaseTrackRecord } from "@/common/netease/models";
import type { useUser } from "@/common/store/user";
import type RendererPlayerPlaylist from "@/common/player/playlist";

type User = ReturnType<typeof useUser>;

// 与 Display 的 playableManager 共用权限判定。原生窗口只负责展示，不能用缓存的判定授权播放。
export const playable = (track: NeteaseTrack, user: User) =>
  NeteaseTrack.playable(track, user).playable;

export function useNativeAvailability(
  playlist: RendererPlayerPlaylist,
  user: User,
  senderId: string
) {
  const job = useRef<null | AbortController>(null);
  const permissions = useRef<null | { version: number; flags: boolean[] }>(null);
  const current = useRef(user);
  current.current = user;
  const schedule = useCallback(
    (list: NeteaseTrackRecord[], version: number) => {
      job.current?.abort();
      const controller = new AbortController();
      job.current = controller;
      const { signal } = controller;
      const account = current.current;
      const cached = permissions.current?.version === version ? permissions.current.flags : null;
      // 复用刚交给 Display 的显示序快照，在空闲帧分片判定。所有分片完成后才发送一包
      // 布尔值。仅位置变化不重算，换列表、切换账号或卸载会撤销上一轮。
      void RendererIdle.run(
        function* () {
          const flags = cached ?? [];
          const liked: boolean[] = [];
          for (const record of list) {
            if (!cached) flags.push(playable(record.detail, account));
            liked.push(Boolean(account?.likedTrackIDs?.ids[record.id]));
            yield;
          }
          return { flags, liked };
        },
        { signal }
      )
        .then(({ flags, liked }) => {
          if (signal.aborted || playlist.listVersion !== version) return;
          permissions.current = { version, flags };
          RendererIPC.MessageChannel.send("bus_deliver_play_list_availability", "process", {
            senderId,
            version,
            playable: flags,
            liked
          });
        })
        .catch((error) => {
          if (!signal.aborted) Log.warn("NativeAvailability", error);
        });
    },
    [playlist, senderId]
  );
  useEffect(() => {
    // 账号或会员状态变化必须重算权限。只变更红心时复用相同顺序的权限快照，
    // 两种变化在同一次渲染中发生时也只启动一轮空闲任务。
    permissions.current = null;
  }, [playlist, user?.userId, user?.profile?.vipType, user?.isLoggedIn]);
  useEffect(() => {
    if (job.current) schedule(playlist.list(), playlist.listVersion);
  }, [
    playlist,
    schedule,
    user?.userId,
    user?.profile?.vipType,
    user?.isLoggedIn,
    user?.likedTrackIDs?.checkPoint
  ]);
  useEffect(
    () => () => {
      job.current?.abort();
      job.current = null;
    },
    []
  );
  return schedule;
}
