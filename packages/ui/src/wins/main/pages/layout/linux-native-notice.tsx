import { useState, useEffect } from "react";
import { Cpu, Keyboard } from "lucide-react";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { RendererFormat } from "@/common/lib/format";
import { useSettings } from "@/common/store/settings";
import { installGnomeShortcut } from "@/common/lib/gnome-shortcut";
import { RendererShortcutConstants } from "@/common/constants/shortcut";

type Notice = "shortcut" | "software";
const key = (notice: Notice) => "aira-hide-linux-" + notice;
function ignored(notice: Notice) {
  try {
    return localStorage.getItem(key(notice)) === "1";
  } catch {
    return false;
  }
}

export default function LinuxNativeNotice() {
  const { shortcuts, preference } = useSettings();
  const spotlight = preference.nativeSpotlight !== false;
  const binding = shortcuts.spotlight ?? RendererShortcutConstants.spotlight;
  const [fallback, setFallback] = useState(false);
  const [suggest, setSuggest] = useState(false);
  const [hidden, setHidden] = useState(() => ({
    software: ignored("software"),
    shortcut: ignored("shortcut")
  }));
  const [pending, setPending] = useState(false);

  useEffect(() => {
    let revision = 0;
    const refresh = async (ready?: boolean) => {
      const current = ++revision;
      const available =
        ready ?? (await RendererIPC.NormalChannel.send("invoke_ui_native_available", undefined));
      const automatic =
        available &&
        !hidden.software &&
        (await RendererIPC.NormalChannel.send("invoke_ui_native_software", "fallback"));
      if (current !== revision) return;
      setFallback(automatic);
      const show =
        available &&
        spotlight &&
        !hidden.shortcut &&
        !automatic &&
        (await RendererIPC.NormalChannel.send("invoke_gnome_spotlight", "suggest")) === "available";
      if (current === revision) setSuggest(show);
    };
    const check = (ready?: boolean) => void refresh(ready).catch(() => undefined);
    const unsubscribe = RendererIPC.MessageChannel.listen(
      "message_deliver_ui_native_available",
      "process",
      check
    );
    check();
    return () => {
      revision++;
      unsubscribe();
    };
  }, [spotlight, hidden]);

  const notice =
    fallback && !hidden.software
      ? "software"
      : suggest && spotlight && !hidden.shortcut
        ? "shortcut"
        : null;
  if (!notice) return null;
  const software = notice === "software";
  const title = software ? "已切换到软件渲染" : "设置 Spotlight 全局快捷键";
  const Icon = software ? Cpu : Keyboard;
  const dismiss = (remember: boolean) => {
    setHidden((state) => ({ ...state, [notice]: true }));
    if (remember) {
      try {
        localStorage.setItem(key(notice), "1");
      } catch {
        // 存储不可用时仅本次关闭。
      }
    }
  };
  const confirm = async () => {
    if (software) return dismiss(false);
    setPending(true);
    const result = await installGnomeShortcut(binding);
    setPending(false);
    if (result === "saved" || result === "unavailable" || result === "cancelled") dismiss(false);
  };
  return (
    <section
      className="surface-popover flex gap-3 rounded-xl p-4 ring-1 ring-ink/10"
      aria-label={title}>
      <Icon className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
      <div className="min-w-0 flex-1">
        <div role="status">
          <h2 className="text-sm font-bold">{title}</h2>
          <p className="mt-1 text-sm text-ink/65">
            {software
              ? "GPUI 默认渲染失败，本次已自动使用软件渲染。若经常出现，可在偏好设置中开启「强制软件渲染」。"
              : `要将 ${RendererFormat.shortcut(binding, "linux")} 写入 GNOME 吗？这样在其他应用中也能打开 Aira Spotlight。稍后也可在快捷键设置中写入。`}
          </p>
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button
            className="rounded-md px-3 py-1.5 text-sm font-medium enabled:cursor-pointer enabled:hover:bg-ink/10"
            type="button"
            disabled={pending}
            onClick={() => dismiss(true)}>
            不再提示
          </button>
          <button
            className="rounded-md bg-primary px-3 py-1.5 text-sm font-semibold text-primary-text enabled:cursor-pointer enabled:hover:bg-primary/80 disabled:opacity-70"
            type="button"
            disabled={pending}
            onClick={() => void confirm()}>
            {software ? "知道了" : pending ? "等待确认…" : "写入快捷键"}
          </button>
        </div>
      </div>
    </section>
  );
}
