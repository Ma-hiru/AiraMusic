import { RendererIPC } from "@mahiru/ipc/renderer";
import { RendererWindow } from "@/common/lib/window";
import { RendererIPCMessageBus } from "@/common/lib/bus";

export async function openPlayListDisplay() {
  await RendererWindow.display.reactReadyAwait();
  RendererIPCMessageBus.display.deliver({ type: "play-list" });
}

/** 只有迷你播放器和灵动岛优先使用 Spotlight。主界面的展示窗入口保持不变。 */
export async function openPlayerQueue(spotlight: boolean) {
  if (spotlight) {
    const opened = await RendererIPC.NormalChannel.send("invoke_open_spotlight", undefined).catch(
      () => false
    );
    if (opened) return;
  }
  await openPlayListDisplay();
}
