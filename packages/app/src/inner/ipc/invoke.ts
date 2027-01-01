import { app, dialog, BrowserWindow } from "electron";
import { MainHandle } from "@/lib/handle";
import { MainRuntime } from "@/lib/runtime";
import { MainGuard } from "@/lib/agent/guard";
import { getDeviceName } from "@/utils/device";
import { fetchFromNode } from "@/lib/net-fetch";
import { openRadio } from "@/inner/ui-native/radio";
import { mergeCacheStoreConfig } from "@/utils/merge";
import { MainAgentContext } from "@/lib/agent/context";
import { getNetworkStatus } from "@/lib/network-status";
import { MainWindowManager } from "@/lib/window-manager";
import { MainScreenResolver } from "@/lib/screen-resolver";
import { MainCacheStoreConstants } from "@/constants/store";
import { gnomeSpotlight } from "@/inner/ui-native/gnome-shortcut";
import { MainStoreForConfig, MainStoreForRenderer } from "@/lib/key-value-store";
import { Log, exportLogFiles, getLogFileNames, runWithLogContext } from "@/lib/log";
import { bindSpotlight, openSpotlight, uiNativeAvailable } from "@/inner/ui-native/driver";
import {
  openPanel,
  closePanel,
  panelVisible,
  nativeWindowsEnabled
} from "@/inner/ui-native/panels";
import Fs from "node:fs/promises";
import type { InvokeHandlers } from "@mahiru/ipc/types";

export const invokeHandlers: InvokeHandlers = {
  invoke_ui_native_available: (event) =>
    (MainGuard.isAppShell(event) || MainGuard.isWindow(event, "miniplayer")) && uiNativeAvailable(),
  invoke_open_radio: async (event) => {
    if (!MainGuard.isWindow(event, "main") || !nativeWindowsEnabled("radio")) return false;
    const opened = await openRadio();
    if (opened) closePanel("lyric");
    return opened;
  },
  invoke_native_panel: async (event, kind) => {
    const main = MainGuard.isWindow(event, "main");
    if (!main && !MainGuard.isWindow(event, "miniplayer")) return false;
    if (kind === "lyric-visible") return panelVisible("lyric");
    if (kind === "close-lyric") {
      closePanel("lyric");
      return true;
    }
    if (kind === "lyric" || (main && kind === "mini")) return openPanel(kind);
    return false;
  },
  invoke_open_spotlight: async (event) => {
    if (!MainGuard.isWindow(event, "main") && !MainGuard.isWindow(event, "miniplayer"))
      return false;
    return openSpotlight();
  },
  invoke_ui_native_software: async (event, value) => {
    if (process.platform !== "linux" || !MainGuard.isAppShell(event))
      throw new Error("无权更改原生渲染设置");
    const services = MainHandle.get()?.services;
    if (!services) throw new Error("应用尚未初始化");
    if (value === "fallback") return !!services.uiNative?.usingSoftwareFallback;
    if (typeof value === "boolean") await services.setNativeSoftwareRendering(value);
    return services.nativeSoftwareRendering;
  },
  invoke_gnome_spotlight: async (event, request) => {
    if (!MainGuard.isAppShell(event)) return "unavailable";
    const win = BrowserWindow.fromWebContents(event.sender);
    return win ? gnomeSpotlight(win, request) : "unavailable";
  },
  invoke_spotlight_shortcut: (event, binding) =>
    MainGuard.isAppShell(event) ? bindSpotlight(binding) : "无权注册快捷键",
  invoke_app_update: async (event, action) => {
    // 更新面板在设置窗口（display）里，主窗口也可能订阅，两者都算应用外壳
    if (!MainGuard.isAppShell(event)) throw new Error("无权访问应用更新");
    const main = MainHandle.get();
    if (!main) throw new Error("应用尚未初始化");

    switch (action) {
      case "get":
        break;
      case "check":
        await main.updater.check();
        break;
      case "download":
        await main.updater.download();
        break;
      case "install":
        main.installUpdate();
        break;
      default:
        throw new Error("无效的应用更新操作");
    }

    return main.updater.state;
  },
  invoke_net_fetch: (_event, request) => fetchFromNode(request),
  invoke_agent_feature_settings_get: (event) =>
    MainGuard.callSync(event, "settings", () => getAgent().getState()),
  invoke_agent_feature_settings_update: (event, options) =>
    MainGuard.call(event, "settings", () => getAgent().updateSettings(options)),
  invoke_agent_connection: (event) =>
    MainGuard.call(event, "agent", () => getAgent().getConnection()),
  invoke_agent_context: (event) =>
    MainGuard.callSync(event, "agent", () => MainAgentContext.snapshot()),
  invoke_fs_select: async (_, type) => {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: type === "dir" ? "选择目录" : "选择文件",
      properties: [type === "dir" ? "openDirectory" : "openFile"]
    });
    if (canceled) return { ok: false, path: "", canceled: true };
    const filePath = filePaths[0];
    if (!filePath) return { ok: false, path: "", error: "无效路径" };
    try {
      const status = await Fs.stat(filePath);
      if (type === "dir" && status.isFile()) {
        return {
          ok: false,
          path: "",
          error: "非目录路径"
        };
      }
      if (type === "file" && status.isDirectory()) {
        return {
          ok: false,
          path: "",
          error: "非文件路径"
        };
      }
      return {
        ok: true,
        path: filePath
      };
    } catch {
      return {
        ok: false,
        path: "",
        error: "路径不存在"
      };
    }
  },
  invoke_fs_save: async (_, { name, buffer }) => {
    const { canceled, filePath } = await dialog.showSaveDialog({
      title: "保存文件",
      defaultPath: name
    });
    if (canceled) return { ok: false, canceled: true };
    if (!filePath) return { ok: false, error: "无效路径" };
    try {
      await Fs.writeFile(filePath, Buffer.from(buffer));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  },
  invoke_log_export: async (event, scope) => {
    try {
      if (scope !== "recent" && scope !== "all") return { ok: false, error: "无效日志范围" };
      const files = await getLogFileNames(scope);
      if (!files.length) return { ok: false, error: "暂无日志可导出" };
      const options = {
        title: "导出日志",
        defaultPath: `${process.env.APP_NAME}-logs-${new Date().toISOString().replace(/[:.]/g, "-")}.tar.gz`,
        filters: [{ name: "日志归档", extensions: ["gz"] }]
      };
      const sender = BrowserWindow.fromWebContents(event.sender);
      const { canceled, filePath } = sender
        ? await dialog.showSaveDialog(sender, options)
        : await dialog.showSaveDialog(options);
      if (canceled) return { ok: false, canceled: true };
      if (!filePath) return { ok: false, error: "无效路径" };
      await exportLogFiles(files, filePath);
      return { ok: true };
    } catch (error) {
      Log.error("invoke(log export)", error);
      return { ok: false, error: String(error) };
    }
  },
  invoke_device_gpu: async () => app.whenReady().then(() => app.getGPUInfo("complete")),
  invoke_device_platform: () => process.platform,
  invoke_device_net: () => getNetworkStatus(),
  invoke_device_name: () => getDeviceName(),
  invoke_window_id: (e) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    return MainWindowManager.getId(sender)!;
  },
  invoke_window_shown: (e, type) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (!sender) return false;
    return MainWindowManager.get(type)?.isVisible() ?? false;
  },
  invoke_window_pinned: (e, type) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (!sender) return false;
    return MainWindowManager.get(type)?.isAlwaysOnTop() ?? false;
  },
  invoke_window_bounds: (e) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    return {
      x: 0,
      y: 0,
      width: 0,
      height: 0,
      workAreaHeight: MainScreenResolver.primary.effectiveWorkAreaSize.height,
      workAreaWidth: MainScreenResolver.primary.effectiveWorkAreaSize.width,
      ...(sender?.getBounds() ?? {})
    };
  },
  invoke_window_maximized: (_, type) => {
    return MainWindowManager.get(type)?.isMaximized() ?? false;
  },
  invoke_window_opened: (e, win) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (!sender) return false;
    return MainWindowManager.has(win);
  },
  invoke_window_fullscreen: (e, type) => {
    const sender = BrowserWindow.fromWebContents(e.sender);
    if (!sender) return false;
    return MainWindowManager.get(type)?.isFullScreen() ?? false;
  },
  invoke_runtime_id: () => MainRuntime.id,
  invoke_runtime_token: () => MainRuntime.storeAccessToken,
  invoke_cache_config_update: (e, config) => {
    try {
      const res = mergeCacheStoreConfig(config);
      if (res.ok) {
        MainStoreForConfig.set("cache", res.config);
        MainHandle.allowedPath = res.config.path;
      }
      return res;
    } catch (err) {
      Log.error("invoke(updateCacheStoreConfig)", err);
      return { ok: false, reason: "配置修改错误" };
    }
  },
  invoke_cache_config_get: () => {
    return MainStoreForConfig.get("cache", MainCacheStoreConstants.DEFAULT_CONFIG);
  },
  invoke_store_set: (_, { key, value }) => {
    try {
      MainStoreForRenderer.set(key, value);
      return { ok: true };
    } catch (err) {
      Log.error(err);
      return { ok: false, reason: "本地数据错误" };
    }
  },
  invoke_store_get: (_, key) => {
    try {
      const value = MainStoreForRenderer.get(key);
      return {
        ok: true,
        value
      };
    } catch (err) {
      Log.error(err);
      return { ok: false, reason: "本地数据错误" };
    }
  },
  invoke_store_delete: (_, key) => {
    try {
      MainStoreForRenderer.delete(key);
      return { ok: true };
    } catch (err) {
      Log.error(err);
      return { ok: false, reason: "本地数据错误" };
    }
  }
};

for (const [key, handler] of Object.entries(invokeHandlers)) {
  invokeHandlers[key as keyof typeof invokeHandlers] = ((...args: any[]) => {
    return runWithLogContext({ traceId: `${key}:${crypto.randomUUID()}` }, () => handler(...args));
  }) as never;
}

function getAgent() {
  const agent = MainHandle.get()?.agent;
  if (!agent) throw new Error("Agent 功能尚未初始化");
  return agent;
}
