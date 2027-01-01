import { userStoreSnapshot } from "@/common/store/user";
import { RendererIPCMessageBus } from "@/common/lib/bus";
import { isUserPlaylist } from "@/common/utils/playlist";
import { NeteaseAPIPlaylist } from "@/common/netease/api";
import { NeteaseServicesPlaylist } from "@/common/netease/services";
import type { AgentToolRequest } from "@mahiru/ipc/types";

type EditInput = Extract<AgentToolRequest, { tool: "agent-tool-playlist-edit" }>["input"];

export async function editAgentPlaylist(input: EditInput, signal: AbortSignal) {
  const store = userStoreSnapshot();
  const user = store._user;
  if (!user || !store.isLoggedIn()) throw new Error("请先登录网易云音乐");
  const { id, tags } = input;
  // 新建歌单可能还没有同步到侧栏。已知归属时不用额外请求详情。
  if (!isUserPlaylist(user, id)) {
    const result = await NeteaseAPIPlaylist.detail(id, signal, 0);
    if (result.code !== 200 || result.playlist?.id !== id) throw new Error("无法确认歌单归属");
    if (result.playlist.creator?.userId !== user.userId) throw new Error("只能编辑自己创建的歌单");
  }
  if (tags?.length) {
    const allowed = await NeteaseServicesPlaylist.categories();
    const invalid = tags.filter((tag) => !allowed.includes(tag));
    if (invalid.length) throw new Error("请使用网易云官方歌单标签，无法识别 " + invalid.join("、"));
  }
  signal.throwIfAborted();
  const current = userStoreSnapshot();
  if (!current.isLoggedIn() || current._user?.userId !== user.userId)
    throw new Error("登录账号已变更，请重新确认歌单");
  const { failed, updated } = await NeteaseAPIPlaylist.updateInfo(input, signal);
  const liked = user.likedPlaylist.id === id;
  RendererIPCMessageBus.modified.twoWay({ type: "user-playlist" });
  RendererIPCMessageBus.modified.twoWay({
    type: "playlist-update",
    id: liked ? null : String(id),
    source: liked ? "like" : "normal"
  });
  if (failed.length)
    throw new Error(
      "已确认更新：" +
        (updated.join("、") || "无") +
        "。未确认成功：" +
        failed.join("、") +
        "。请先核对歌单，不要重复提交。"
    );
  return { id, updated };
}
