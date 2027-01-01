import { promisify } from "node:util";
import { join, isAbsolute } from "node:path";
import { execFile } from "node:child_process";
import { dialog, type BrowserWindow } from "electron";
import { watch, rmSync, openSync, closeSync, constants } from "node:fs";
import { Log } from "@/lib/log";
import { MainRuntime } from "@/lib/runtime";
import type { InvokeEventMaps } from "@mahiru/ipc/types";

import { accelerator } from "./shortcut";

const run = promisify(execFile);
const schema = "org.gnome.settings-daemon.plugins.media-keys";
const list = "custom-keybindings";
const path =
  "/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/airamusic-spotlight/";
const name = "Aira Spotlight";
const entry = (id: string) => `${schema}.custom-keybinding:${id}`;
async function settings(...args: string[]) {
  const { stderr, stdout } = await run("gsettings", args, { timeout: 3000 });
  // dconf 没有写入权限时可能只打印警告，进程仍以 0 退出。
  if (stderr.trim()) throw new Error(stderr);
  return stdout.trim();
}

function signalPath() {
  const dir = process.env["XDG_RUNTIME_DIR"];
  if (
    process.platform !== "linux" ||
    MainRuntime.linuxDesktop !== "gnome" ||
    !dir ||
    !isAbsolute(dir) ||
    (process.env["XDG_SESSION_TYPE"] !== "wayland" && !process.env["WAYLAND_DISPLAY"])
  )
    return;
  return join(dir, "airamusic-spotlight");
}

// GNOME 从桌面启动开发版 Electron 时，可能在单实例转发前就被 AppArmor 拦下。
// 只监听当前用户运行目录的时间戳变化，不执行文件内容，也不需要轮询。
export function listenGnomeSpotlight(open: () => void) {
  const file = signalPath();
  if (!file) return;
  try {
    closeSync(openSync(file, constants.O_CREAT | constants.O_NOFOLLOW | constants.O_RDONLY, 0o600));
    const watcher = watch(file, { persistent: false }, (event) => {
      if (event === "change") open();
    });
    watcher.on("error", (error) => Log.warn("GNOME Spotlight", error));
    return () => {
      watcher.close();
      try {
        rmSync(file, { force: true });
      } catch (error) {
        Log.warn("GNOME Spotlight", error);
      }
    };
  } catch (error) {
    Log.warn("GNOME Spotlight", error);
  }
}

function gnomeBinding(key: string) {
  const parts = key.split("+");
  const last = parts.pop()!;
  const symbol = last.startsWith("F") && last.length > 1 ? last : last.toLowerCase();
  return parts.map((modifier) => `<${modifier}>`).join("") + symbol;
}

async function paths() {
  const raw = await settings("get", schema, list);
  // 只接受标准的 GVariant 路径列表。不能解析就中止，不能把别人的快捷键覆盖为空列表。
  const entries = raw.replace(/^@as /, "").replaceAll("'", '"');
  const ids: unknown = JSON.parse(entries);
  if (
    !Array.isArray(ids) ||
    !ids.every((id) => typeof id === "string" && /^\/(?:[\w-]+\/)+$/.test(id))
  )
    throw new Error("Invalid shortcut paths");
  return ids as string[];
}

function normalize(value: string) {
  const key = value
    .replaceAll(/['"]/g, "")
    .toLowerCase()
    .replaceAll(/<(primary|ctrl)>/g, "<control>");
  return (key.match(/<[^>]+>/g) ?? []).sort().join("") + key.replaceAll(/<[^>]+>/g, "");
}

async function writeShortcut(binding: string, command: string) {
  const ids = await paths();
  const target = entry(path);
  const previous = await settings("get", target, "name");
  if (previous !== `'${name}'` && (ids.includes(path) || previous !== "''"))
    return { error: "Spotlight 的快捷键路径已被其他程序使用，未修改 GNOME 设置" };
  for (const id of ids) {
    if (
      id !== path &&
      normalize(await settings("get", entry(id), "binding")) === normalize(binding)
    )
      return { error: "已有 GNOME 自定义快捷键使用该组合，请先更换组合键" };
  }

  // 先填好专属记录，再把路径追加到最新列表；重复确认只更新自己的记录。
  await settings("set", target, "name", JSON.stringify(name));
  await settings("set", target, "command", JSON.stringify(command));
  await settings("set", target, "binding", JSON.stringify(binding));
  const latest = await paths();
  if (!latest.includes(path))
    await settings("set", schema, list, JSON.stringify([...latest, path]));
  return "saved" as const;
}

let pending = false;
export async function gnomeSpotlight(
  win: BrowserWindow,
  request: InvokeEventMaps["invoke_gnome_spotlight"][0]
): InvokeEventMaps["invoke_gnome_spotlight"][1] {
  const file = signalPath();
  if (!file) return "unavailable";
  if (request === "check") return "available";
  // 已用新命令的用户无需再次设置。旧版 Electron 启动命令则需要用户重新确认。
  if (request === "suggest") {
    try {
      const command = await settings("get", entry(path), "command");
      if (
        (await paths()).includes(path) &&
        command.includes("/usr/bin/touch -c --") &&
        command.includes(file)
      )
        return "saved";
      return "available";
    } catch {
      return "unavailable";
    }
  }
  const key = accelerator(request);
  if (!key) return { error: "无效的 Spotlight 快捷键" };
  if (pending || win.isDestroyed()) return "cancelled";
  pending = true;
  try {
    // GLib 解析单引号转义。-c 使应用未运行时的快捷键无副作用。
    const command = "/usr/bin/touch -c -- '" + file.replaceAll("'", "'\\''") + "'";
    const { response } = await dialog.showMessageBox(win, {
      type: "question",
      buttons: ["取消", "写入快捷键"],
      defaultId: 0,
      cancelId: 0,
      message: `将 ${key} 写入 GNOME 自定义快捷键？`,
      detail: `将创建或更新「${name}」，用于唤起运行中的 AiraMusic。此设置会保留在系统中，可在系统设置的「键盘」中删除。\n\n${command}`
    });
    if (response !== 1 || win.isDestroyed()) return "cancelled";
    return await writeShortcut(gnomeBinding(key), command);
  } catch {
    return { error: "无法写入 GNOME，请检查 gsettings 和系统快捷键权限" };
  } finally {
    pending = false;
  }
}
