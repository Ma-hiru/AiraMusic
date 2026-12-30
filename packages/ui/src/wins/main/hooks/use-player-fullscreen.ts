import { throttle } from "lodash-es";
import { useAtom, useAtomValue } from "jotai";
import { useRef, useLayoutEffect } from "react";
import { playModalAtom, playerFullscreenAtom } from "@/wins/main/atoms/layout";

const ENTER_PLAYER_FULLSCREEN_TIMEOUT = 3_500;

export function usePlayerFullscreen() {
  const [playerFullscreen, setPlayerFullscreen] = useAtom(playerFullscreenAtom);
  const playerModal = useAtomValue(playModalAtom);
  const containerRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;

    let timer: Undefinable<number>;
    const controller = new AbortController();
    const move = throttle(() => {
      setPlayerFullscreen(false);
      if (controller.signal.aborted) return;
      timer && window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (controller.signal.aborted) return;
        setPlayerFullscreen(true);
      }, ENTER_PLAYER_FULLSCREEN_TIMEOUT);
    }, 100);
    const leave = () => {
      if (controller.signal.aborted) return;
      timer && window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (controller.signal.aborted) return;
        setPlayerFullscreen(true);
      }, ENTER_PLAYER_FULLSCREEN_TIMEOUT);
    };
    element.addEventListener("mouseleave", leave, { passive: true });
    element.addEventListener("mousemove", move, { passive: true });
    return () => {
      controller.abort();
      move.cancel();
      timer && window.clearTimeout(timer);
      element.removeEventListener("mouseleave", leave);
      element.removeEventListener("mousemove", move);
    };
  }, [playerFullscreen, setPlayerFullscreen]);

  return {
    playerFullscreen: playerFullscreen && playerModal,
    playerModal,
    containerRef
  };
}
