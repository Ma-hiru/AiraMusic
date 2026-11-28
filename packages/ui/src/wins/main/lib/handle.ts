import { getRendererPlayer } from "@/common/player";
import { useListenable } from "@/common/hooks/use-listenable";

export default class RendererPlayerHandle {
  static get player() {
    return getRendererPlayer();
  }

  static get usePlayer() {
    return usePlayer;
  }

  static [Symbol.dispose]() {
    this.player[Symbol.dispose]();
  }
}

function usePlayer() {
  return useListenable(getRendererPlayer());
}
