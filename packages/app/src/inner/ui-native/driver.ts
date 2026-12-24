import { Log } from "@/lib/log";
import { MainHandle } from "@/lib/handle";
import type { IPCTransportReceiveData } from "@mahiru/ui-native";
import type { InvokeEventMaps, NormalEventMaps } from "@mahiru/ipc/types";

import { accelerator, spotlightLabel, releaseSpotlight, registerSpotlight } from "./shortcut";

export function send(data: IPCTransportReceiveData) {
  const service = MainHandle.get()?.services?.uiNative;
  if (!service) return;
  void service.send(data).catch((error) => {
    // 断管时尚在排队的写操作会一起失败，退出原因由服务生命周期统一记录。
    if (service.available) Log.warn("ui-native", error);
  });
}

let enabled = true;
let configured = false;
let autoPopups = false;

// 主窗口可能先于原生服务完成登录。连接时补发，进程间只传是否允许自动弹窗。
export function syncAutoPopups(allowed = autoPopups) {
  autoPopups = allowed;
  send({ Global: { AutoPopups: allowed } });
}

export function uiNativeAvailable() {
  return !!MainHandle.get()?.services?.uiNative;
}

export async function openSpotlight() {
  if (!enabled || !configured) return false;
  return (await MainHandle.get()?.services?.uiNative?.openSpotlight()) ?? false;
}

export function syncSpotlight() {
  // 快捷键注册与服务握手可能先后颠倒。使用实际绑定成功的按键，冲突时绝不提示错误的快捷键。
  if (configured) send({ Global: { Spotlight: { enabled, shortcut: spotlightLabel() } } });
}
export function setSpotlightEnabled(value: boolean) {
  enabled = value;
  if (!enabled) {
    releaseSpotlight();
    configured = true;
    syncSpotlight();
  }
}
export function bindSpotlight(binding: InvokeEventMaps["invoke_spotlight_shortcut"][0]) {
  if (!enabled || !uiNativeAvailable()) return accelerator(binding) ? "" : "无效的快捷键";
  const error = registerSpotlight(binding, () => send("ToggleSpotlight"));
  configured = true;
  syncSpotlight();
  return error;
}

export function showNativeOSD(data: NormalEventMaps["event_native_osd"]) {
  if (typeof data?.text !== "string" || !data.text.trim()) return;
  const icon = data.icon ?? "Info";
  if (!["Volume", "Muted", "Heart", "Unheart", "Repeat", "Shuffle", "Info"].includes(icon)) return;
  send({
    Osd: {
      text: data.text.trim().slice(0, 100),
      icon,
      duration_ms: Number.isFinite(data.durationMs)
        ? Math.round(Math.min(5000, Math.max(500, data.durationMs!)))
        : 1500,
      level: Number.isFinite(data.level) ? Math.min(1, Math.max(0, data.level!)) : null
    }
  });
}
