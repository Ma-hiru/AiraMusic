import { globalShortcut } from "electron";
import type { InvokeEventMaps } from "@mahiru/ipc/types";

type Binding = InvokeEventMaps["invoke_spotlight_shortcut"][0];
const modifiers = { ctrl: "Control", shift: "Shift", alt: "Alt", meta: "Super" };
let current = "";

export function accelerator(binding: Binding) {
  const keys = binding?.modifiers;
  if (
    !Array.isArray(keys) ||
    !keys.some((key) => key === "ctrl" || key === "alt" || key === "meta") ||
    keys.some((key) => !Object.hasOwn(modifiers, key)) ||
    typeof binding.key !== "string"
  )
    return null;
  const key = binding.key === " " ? "Space" : binding.key.toUpperCase();
  if (!/^(?:[A-Z0-9]|F(?:[1-9]|1[0-9]|2[0-4])|Space)$/.test(key)) return null;
  return [
    ...Object.entries(modifiers)
      .filter(([name]) => keys.some((k) => k === name))
      .map(([, value]) => value),
    key
  ].join("+");
}

export function spotlightLabel() {
  return current
    .replace("Control+", "Ctrl+")
    .replace("Super+", process.platform === "darwin" ? "Cmd+" : "Super+");
}

export function releaseSpotlight() {
  if (current) globalShortcut.unregister(current);
  current = "";
}

export function registerSpotlight(binding: Binding, toggle: () => void) {
  const value = accelerator(binding);
  if (!value) return "请用 Ctrl、Alt 或系统键搭配字母、数字、空格或功能键";
  if (value === current) return "";
  // 注册成功后才替换旧键，冲突或平台不支持时保留上一次可用的绑定。
  try {
    if (globalShortcut.register(value, toggle)) {
      releaseSpotlight();
      current = value;
      return "";
    }
  } catch {
    return "系统不支持此快捷键，请更换组合";
  }
  return "系统快捷键已被占用或不可用，请更换组合";
}
