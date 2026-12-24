import { useState, useEffect } from "react";
import { RendererIPC } from "@mahiru/ipc/renderer";

/** 先订阅再读快照。等待快照时若收到退出通知，迟到的旧状态不能重新启用原生入口。 */
export function useUINativeAvailable() {
  const [available, setAvailable] = useState<boolean>();
  useEffect(() => {
    let acceptSnapshot = true;
    const unsubscribe = RendererIPC.MessageChannel.listen(
      "message_deliver_ui_native_available",
      "process",
      (value) => {
        acceptSnapshot = false;
        setAvailable(value);
      }
    );
    void RendererIPC.NormalChannel.send("invoke_ui_native_available", undefined)
      .catch(() => false)
      .then((value) => {
        if (acceptSnapshot) setAvailable(value);
      });
    return () => {
      acceptSnapshot = false;
      unsubscribe();
    };
  }, []);
  return available;
}
