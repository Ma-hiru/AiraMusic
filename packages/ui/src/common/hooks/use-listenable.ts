import { useEffect } from "react";
import { useLatestRef } from "@/common/hooks/use-latest-ref";

import { useUpdate } from "./use-update";

export function useListenable<
  T extends { readonly _innerCount?: number; addListener(listener: () => void): () => void }
>(listenable: T, disable = false) {
  const update = useUpdate();
  const renderedVersion = useLatestRef(listenable._innerCount);

  useEffect(() => {
    if (disable) return;
    const unsubscribe = listenable.addListener(update);
    // 首个 WS 快照可能在 render 与订阅之间到达。检查版本以补上这次状态变化。
    if (renderedVersion.current !== listenable._innerCount) update();
    return unsubscribe;
  }, [disable, listenable, renderedVersion, update]);

  return listenable;
}
