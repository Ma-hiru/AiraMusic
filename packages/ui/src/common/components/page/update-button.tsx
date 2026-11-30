import { useState } from "react";
import { ExternalLink } from "lucide-react";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { RendererVersion } from "@/common/lib/version";
import AppToast from "@/common/components/display/toast";
import type { InvokeEventArgs } from "@mahiru/ipc/types";
import type { useAppUpdate } from "@/common/hooks/use-app-update";

type UpdateAction = Exclude<InvokeEventArgs<"invoke_app_update">, "get">;

const failureLabels: Record<UpdateAction, string> = {
  check: "检查更新失败",
  download: "下载更新失败",
  install: "启动更新失败"
};

export default function AppUpdateButton({ update }: { update: ReturnType<typeof useAppUpdate> }) {
  const { state, invoke } = update;
  const [busy, setBusy] = useState(false);
  if (!state) return null;

  const canRecheck = state.status === "available" && state.action === "release";
  const opensReleasePage = state.status === "current" || canRecheck;
  const releaseUrl = "version" in state ? state.releaseUrl : undefined;
  let action: UpdateAction = "check";
  let label = "检查更新";
  switch (state.status) {
    case "current":
      label = "已是最新版";
      break;
    case "checking":
      label = "正在检查…";
      break;
    case "available":
      label = opensReleasePage ? "打开发布页" : "下载更新";
      action = "download";
      break;
    case "downloading":
      label = `下载中 ${state.percent}%`;
      break;
    case "downloaded":
      action = "install";
      label = "点击安装";
      break;
    case "installing":
      label = "安装中…";
      break;
  }

  function openReleasePage() {
    RendererIPC.NormalChannel.send("event_window_browser", {
      url: releaseUrl ?? `${RendererVersion.homePage}/releases`
    });
  }

  async function runUpdate(action: UpdateAction) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await invoke(action);
      if (
        (action === "check" || action === "download") &&
        (result.status === "error" || result.status === "available") &&
        result.error
      ) {
        AppToast.show({ type: "error", text: `${failureLabels[action]}：${result.error}` });
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      AppToast.show({ type: "error", text: `${failureLabels[action]}：${reason}` });
    } finally {
      setBusy(false);
    }
  }

  const percent = state.status === "downloading" ? state.percent : null;
  const errorText = state.status === "available" ? state.error : undefined;
  return (
    <>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
        <button
          className="flex h-10 w-full items-center justify-center gap-2 rounded-md bg-primary px-5 text-sm font-bold text-primary-text transition-colors enabled:cursor-pointer enabled:hover:bg-primary/80 disabled:cursor-wait disabled:opacity-60 sm:w-auto sm:min-w-36"
          type="button"
          title={opensReleasePage ? "打开发布页" : undefined}
          onClick={opensReleasePage ? openReleasePage : () => void runUpdate(action)}
          disabled={
            busy ||
            state.status === "checking" ||
            state.status === "downloading" ||
            state.status === "installing"
          }>
          {label}
          {opensReleasePage && <ExternalLink className="size-3.5 opacity-75" aria-hidden />}
        </button>
        {canRecheck && (
          <button
            className="h-10 rounded-md px-4 text-sm font-medium text-ink/80 transition-colors enabled:cursor-pointer enabled:hover:bg-ink/10 enabled:hover:text-ink disabled:opacity-60"
            type="button"
            disabled={busy}
            onClick={() => void runUpdate("check")}>
            重新检查
          </button>
        )}
      </div>
      {percent !== null && (
        <div
          className="mt-2 h-1.5 w-full overflow-hidden rounded-md bg-ink/20"
          aria-valuemin={0}
          role="progressbar"
          aria-label="更新下载进度"
          aria-valuemax={100}
          aria-valuenow={percent}>
          <span
            className="block h-full rounded-md bg-primary motion-safe:transition-[width]"
            style={{ width: `${percent}%` }}
          />
        </div>
      )}
      {errorText && (
        <p className="mt-2 text-xs text-danger" role="alert">
          {errorText}
        </p>
      )}
    </>
  );
}
