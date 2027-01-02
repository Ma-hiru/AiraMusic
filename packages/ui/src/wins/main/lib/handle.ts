import { RendererCache } from "@/common/lib/cache";
import { createPlayerAudio } from "@/common/player/backend";
import { useListenable } from "@/common/hooks/use-listenable";
import RendererPlayer from "@/common/player/core";

// 部分组件在模块求值时就读取 player。入口只等待一次握手，保证首次访问已经选定后端，
// 恢复进度、绑定事件和后续同步控制始终使用同一实例，React 重挂载也不会再次争抢控制权。
const audio = await createPlayerAudio();
const saved = RendererCache.browser.getOne<ReturnType<typeof RendererPlayer.save>>("app_player");

export default class RendererPlayerHandle {
  static readonly player = saved
    ? RendererPlayer.fromSave(saved, audio)
    : new RendererPlayer({ audio });

  static readonly usePlayer = usePlayer;

  static [Symbol.dispose]() {
    this.player.audio.pause();
    RendererCache.browser.setOne("app_player", RendererPlayer.save(this.player));
  }
}

function usePlayer() {
  return useListenable(RendererPlayerHandle.player);
}
