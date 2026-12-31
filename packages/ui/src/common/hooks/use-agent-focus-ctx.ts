import { useEffect } from "react";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { RendererWindow } from "@/common/lib/window";
import { useLatestRef } from "@/common/hooks/use-latest-ref";
import { useStableObject } from "@/common/hooks/use-stable-object";
import type { AgentFocusContext } from "@mahiru/ipc/types";

export function useAgentFocusCtx(ctx: AgentFocusContext, active: boolean) {
  const stableCtx = useStableObject(ctx);

  const latest = useLatestRef(stableCtx);

  // 名称加载完成、搜索词或分类变化都只更新快照。此时发送 hidden 会让
  // 主进程短暂丢失当前页，恰好打开 Agent 时就可能读到另一个窗口。
  useEffect(() => {
    if (active) RendererIPC.MessageChannel.send("bus_deliver_focus_context", "process", stableCtx);
  }, [active, stableCtx]);

  useEffect(() => {
    if (!active) return;
    const unsubscribe = RendererWindow.current.addEventListener("focus", () => {
      RendererIPC.MessageChannel.send("bus_deliver_focus_context", "process", latest.current);
    });
    return () => {
      unsubscribe();
      RendererIPC.MessageChannel.send("bus_deliver_focus_context", "process", { page: "hidden" });
    };
  }, [active, latest]);
}
