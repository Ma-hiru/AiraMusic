import { useState } from "react";
import { CircleArrowUp } from "lucide-react";
import { RendererWindow } from "@/common/lib/window";
import { RendererIPCMessageBus } from "@/common/lib/bus";
import { useAppUpdate } from "@/common/hooks/use-app-update";
import AppToast from "@/common/components/display/toast";

const ignoredVersionKey = "aira-ignored-update-version";

export default function UpdateNotice() {
  const { state } = useAppUpdate();
  const [dismissedVersion, setDismissedVersion] = useState(() => {
    try {
      return localStorage.getItem(ignoredVersionKey);
    } catch {
      return null;
    }
  });
  const [opening, setOpening] = useState(false);
  const version =
    state?.status === "available" || state?.status === "downloaded" ? state.version : undefined;
  if (!version || version === dismissedVersion) return null;

  function ignoreVersion(version: string) {
    setDismissedVersion(version);
    try {
      localStorage.setItem(ignoredVersionKey, version);
    } catch {
      // 存储不可用时，仍可在当前运行期间关闭提示。
    }
  }

  async function openUpdate(version: string) {
    setOpening(true);
    try {
      await RendererWindow.display.reactReadyAwait();
      RendererIPCMessageBus.display.deliver({ type: "update" });
      setDismissedVersion(version);
    } catch {
      AppToast.show({ type: "error", text: "无法打开更新页面，请重试" });
    } finally {
      setOpening(false);
    }
  }

  return (
    <section
      className="surface-popover absolute inset-x-4 top-[calc(var(--top-control-height)+0.75rem)] z-31 flex gap-3 rounded-xl p-4 ring-1 ring-ink/10 sm:left-auto sm:w-88"
      aria-label="应用更新">
      <CircleArrowUp className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
      <div className="min-w-0 flex-1">
        <div role="status">
          <h2 className="text-sm font-bold">有新版</h2>
          <p className="mt-1 text-sm text-ink/65">AiraMusic v{version} 已发布。</p>
        </div>
        <div className="mt-3 flex flex-wrap justify-end gap-2">
          <button
            className="rounded-md px-3 py-1.5 text-sm font-medium enabled:cursor-pointer enabled:hover:bg-ink/10"
            type="button"
            disabled={opening}
            onClick={() => ignoreVersion(version)}>
            忽略此版本
          </button>
          <button
            className="rounded-md bg-primary px-3 py-1.5 text-sm font-semibold text-primary-text enabled:cursor-pointer enabled:hover:bg-primary/80 disabled:opacity-70"
            type="button"
            disabled={opening}
            onClick={() => void openUpdate(version)}>
            {opening ? "正在打开…" : "更新"}
          </button>
        </div>
      </div>
    </section>
  );
}
