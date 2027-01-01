import { RendererIPC } from "@mahiru/ipc/renderer";
import { type ShortcutBinding, RendererShortcutConstants } from "@/common/constants/shortcut";
import AppToast from "@/common/components/display/toast";

export async function installGnomeShortcut(
  binding: ShortcutBinding = RendererShortcutConstants.spotlight
) {
  try {
    const result = await RendererIPC.NormalChannel.send("invoke_gnome_spotlight", binding);
    if (result === "saved") AppToast.show({ type: "success", text: "已写入 GNOME 自定义快捷键" });
    else if (typeof result === "object") AppToast.show({ type: "error", text: result.error });
    return result;
  } catch {
    AppToast.show({ type: "error", text: "无法写入 GNOME 快捷键" });
  }
}
