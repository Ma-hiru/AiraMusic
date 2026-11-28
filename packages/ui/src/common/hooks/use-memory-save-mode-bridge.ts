import { useEffect } from "react";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { useSettings } from "@/common/store/settings";

/**
 * @desc 把「省内存模式」开关同步给主进程 \
 * 设置本身由 settings store 持久化，主进程只负责在主窗口隐藏后释放它
 */
export function useMemorySaveModeBridge() {
  const enabled = useSettings().performance.memorySaveMode;

  useEffect(() => {
    RendererIPC.NormalChannel.send("event_main_window_memory_mode", enabled);
  }, [enabled]);
}
