import { useState, useEffect, useCallback } from "react";
import { RendererIPC } from "@mahiru/ipc/renderer";
import type { AppUpdateState, InvokeEventArgs } from "@mahiru/ipc/types";

export function useAppUpdate() {
  const [state, setState] = useState<AppUpdateState>();
  const receive = useCallback((next: AppUpdateState) => {
    setState((current) => ((current?.revision ?? 0) > (next.revision ?? 0) ? current : next));
  }, []);

  useEffect(() => {
    let active = true;
    const unsubscribe = RendererIPC.MessageChannel.listen(
      "message_deliver_app_update",
      "process",
      receive
    );
    // 窗口可能在主进程检查完成后才打开，先订阅，再读取快照。
    async function readSnapshot() {
      try {
        const snapshot = await RendererIPC.NormalChannel.send("invoke_app_update", "get");
        if (active) receive(snapshot);
      } catch {
        if (active) setState((current) => current ?? { status: "idle" });
      }
    }
    void readSnapshot();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [receive]);

  async function invoke(action: InvokeEventArgs<"invoke_app_update">) {
    const result = await RendererIPC.NormalChannel.send("invoke_app_update", action);
    receive(result);
    return result;
  }

  return { state, invoke };
}
