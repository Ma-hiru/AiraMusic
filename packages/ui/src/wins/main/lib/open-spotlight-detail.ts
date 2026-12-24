import { NeteaseImageSize } from "@/common/enum";
import { RendererWindow } from "@/common/lib/window";
import { RendererIPCMessageBus } from "@/common/lib/bus";
import { NeteaseNetworkImage } from "@/common/netease/models";
import type { MessageData } from "@mahiru/ipc/types";
import type RendererPlayerPlaylist from "@/common/player/playlist";

type Detail = Extract<MessageData<"bus_dispatch_player_action">, { type: "spotlight-detail" }>;

/** 由持有播放列表的主窗口解析原图。只信任当前曲目和队列中现存的 ID，避免换列表后误开旧资源。
 * 等 React 订阅就绪再投递，覆盖首次创建、已经隐藏和正在显示的窗口。 */
export async function openSpotlightDetail(
  { id, kind }: Detail,
  playlist: RendererPlayerPlaylist,
  current?: NeteaseTrackModel
) {
  const records = playlist.listRaw();
  if (kind === "cover") {
    const track = current?.id === id ? current : records.find((t) => t.id === id)?.detail;
    if (!track?.al?.picUrl) return;
    const image = NeteaseNetworkImage.fromTrackCover(track).setSize(NeteaseImageSize.raw);
    await RendererWindow.image.reactReadyAwait();
    RendererIPCMessageBus.preview.deliver({ url: image.src, alt: image.alt });
    return;
  }
  const matches = (detail: NeteaseTrackModel) =>
    kind === "album" ? detail.al?.id === id : detail.ar?.some((artist) => artist.id === id);
  if (!(current && matches(current)) && !records.some(({ detail }) => matches(detail))) return;
  await RendererWindow.display.reactReadyAwait();
  RendererIPCMessageBus.display.deliver({ type: kind, id });
}
