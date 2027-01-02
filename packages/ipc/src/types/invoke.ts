import type { NetFetchRequest, NetFetchResponse } from "./net";
import type { AgentAppContext, AgentInvokeResult } from "./agent";

export type AgentConnection = { token: string; endpoint: string };

export type AgentFeatureSettingsConfig = {
  mcpPort: number;
  mcpTools: string[];
  mcpEnabled: boolean;
  agentEnabled: boolean;
};

export type AgentFeatureSettingsMcpTool = {
  name: string;
  label: string;
  description: string;
  risk: "read" | "write" | "destructive";
};

export type AgentFeatureSettingsState = AgentFeatureSettingsConfig & {
  /** 本次应用启动后实际采用的配置；它不会因仅持久化设置而偷偷热启服务。 */
  restartRequired: boolean;
  effective: AgentFeatureSettingsConfig;
  availableMcpTools: AgentFeatureSettingsMcpTool[];
};

export type AgentFeatureSettingsUpdateInput = Partial<AgentFeatureSettingsConfig>;

type AppUpdateRelease = { version: string; releaseUrl?: string; releaseNotes?: string };

export type AppUpdateState = { revision?: number } & (
  | { status: "idle" | "checking" }
  | { error: string; status: "error" }
  | (AppUpdateRelease &
      (
        | { status: "current" | "installing" }
        | { percent: number; status: "downloading" }
        | { status: "downloaded"; action: "install" | "open-installer" }
        | { error?: string; status: "available"; action: "release" | "download" | "open-installer" }
      ))
);

type SpotlightBinding = { key: string; modifiers?: ("alt" | "ctrl" | "meta" | "shift")[] };

/** Invoke 事件类型以及参数 */
export type InvokeEventMaps = {
  invoke_open_radio: [undefined, Promise<boolean>];
  invoke_ui_native_available: [undefined, boolean];
  invoke_open_spotlight: [undefined, Promise<boolean>];
  invoke_spotlight_shortcut: [SpotlightBinding, string];
  invoke_ui_native_software: ["get" | boolean | "fallback", Promise<boolean>];
  invoke_app_update: ["get" | "check" | "install" | "download", Promise<AppUpdateState>];
  invoke_native_panel: ["mini" | "lyric" | "close-lyric" | "lyric-visible", Promise<boolean>];
  invoke_gnome_spotlight: [
    "check" | "suggest" | SpotlightBinding,
    Promise<"saved" | "available" | "cancelled" | "unavailable" | { error: string }>
  ];
  // runtime
  invoke_runtime_id: [undefined, string];
  invoke_runtime_token: [undefined, string];
  // window
  invoke_window_id: [undefined, WindowType];
  invoke_window_shown: [WindowType, boolean];
  invoke_window_opened: [WindowType, boolean];
  invoke_window_pinned: [WindowType, boolean];
  invoke_window_maximized: [WindowType, boolean];
  invoke_window_fullscreen: [WindowType, boolean];
  invoke_window_bounds: [
    undefined,
    {
      x: number;
      y: number;
      width: number;
      height: number;
      workAreaWidth: number;
      workAreaHeight: number;
    }
  ];
  // device
  invoke_device_gpu: [undefined, Promise<unknown>];
  invoke_device_name: [undefined, Promise<string>];
  invoke_device_platform: [undefined, NodeJS.Platform];
  invoke_device_net: [undefined, Promise<NetworkStatus>];
  invoke_net_fetch: [NetFetchRequest, Promise<NetFetchResponse>];
  // store
  invoke_store_delete: [string, { ok: true } | { ok: false; reason?: string }];
  invoke_store_get: [string, { ok: false; reason?: string } | { ok: true; value: JsonValue }];
  invoke_store_set: [
    { key: string; value: JsonValue },
    { ok: true } | { ok: false; reason?: string }
  ];
  // log
  invoke_log_export: [
    scope: "all" | "recent",
    Promise<{ ok: boolean; error?: string; canceled?: boolean }>
  ];
  // fs
  invoke_fs_select: [
    type: "dir" | "file",
    Promise<{ ok: boolean; path: string; error?: string; canceled?: boolean }>
  ];
  invoke_fs_save: [
    { name: string; buffer: ArrayBuffer },
    Promise<{ ok: boolean; error?: string; canceled?: boolean }>
  ];
  // go cache
  invoke_cache_config_get: [undefined, { ttl: string; path: string; capacity: number }];
  invoke_cache_config_update: [
    { ttl?: string; path?: string; capacity?: number },
    (
      | { ok: false; reason: string }
      | { ok: true; config: { ttl: string; path: string; capacity: number } }
    )
  ];
  // IPC 仅下发当前角色的短期连接信息。命令、事件和音频数据全部走本地 WS。
  invoke_player_connection: [
    "observer" | "controller",
    Promise<{ key: string; port: number; storePort?: number }>
  ];
  // agent
  invoke_agent_context: [undefined, AgentInvokeResult<AgentAppContext>];
  invoke_agent_connection: [undefined, Promise<AgentInvokeResult<AgentConnection>>];
  invoke_agent_feature_settings_get: [undefined, AgentInvokeResult<AgentFeatureSettingsState>];
  invoke_agent_feature_settings_update: [
    AgentFeatureSettingsUpdateInput,
    Promise<AgentInvokeResult<AgentFeatureSettingsState>>
  ];
};

/** Invoke 事件类型 */
export type InvokeEvent = keyof InvokeEventMaps;

/** Invoke 事件参数类型 */
export type InvokeEventArgs<T extends InvokeEvent> = InvokeEventMaps[T][0];

/** Invoke 事件负载类型 */
export type InvokeEventPayload<T extends InvokeEvent> = InvokeEventMaps[T][1];
