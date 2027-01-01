import { cx } from "@emotion/css";
import { memo, type FC, useState, useEffect } from "react";
import {
  Play,
  Disc3,
  Search,
  Volume1,
  Volume2,
  VolumeX,
  Keyboard,
  SkipBack,
  RotateCcw,
  SkipForward,
  type LucideIcon
} from "lucide-react";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { RendererDevice } from "@/common/lib/device";
import { RendererFormat } from "@/common/lib/format";
import {
  type ShortcutAction,
  type ShortcutBindingMap,
  RendererShortcutConstants
} from "@/common/constants/shortcut";
import Card from "@/common/components/layout/card";
import AppToast from "@/common/components/display/toast";
import type { NeteaseSettingsModel } from "@/common/netease/models";

import BaseItem from "./base-item";

interface ShortcutSettings {
  data: ShortcutBindingMap;
  spotlightEnabled?: boolean;
  patchSettings: NormalFunc<[patch: Partial<NeteaseSettingsModel>]>;
}

const actionIcons: Record<ShortcutAction, LucideIcon> = {
  playToggle: Play,
  prevTrack: SkipBack,
  nextTrack: SkipForward,
  volumeUp: Volume2,
  volumeDown: Volume1,
  muteToggle: VolumeX,
  playModalToggle: Disc3
};

const actions = [...(Object.keys(actionIcons) as ShortcutAction[]), "spotlight"] as const;
const labels = {
  ...RendererShortcutConstants.actionLabels,
  spotlight: "Aira Spotlight（系统全局）"
};
const defaults = RendererShortcutConstants.defaultBindings;
const icons = { ...actionIcons, spotlight: Search };
const register = async (shortcuts: ShortcutBindingMap) => {
  const error = await RendererIPC.NormalChannel.send(
    "invoke_spotlight_shortcut",
    shortcuts.spotlight ?? RendererShortcutConstants.spotlight
  ).catch(() => "无法注册全局快捷键");
  if (error) AppToast.show({ type: "error", text: error });
  return !error;
};

const platform = await RendererDevice.platform;

function LinuxSpotlight({ binding }: { binding: ShortcutBindingMap["spotlight"] }) {
  const [manual, setManual] = useState(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const check = async () => {
      const result = await RendererIPC.NormalChannel.send("invoke_gnome_spotlight", "check").catch(
        () => "unavailable"
      );
      setManual(result === "available");
    };
    void check();
  }, []);

  const install = async () => {
    setPending(true);
    try {
      const result = await RendererIPC.NormalChannel.send(
        "invoke_gnome_spotlight",
        binding ?? RendererShortcutConstants.spotlight
      );
      if (result === "saved") AppToast.show({ type: "success", text: "已写入 GNOME 自定义快捷键" });
      else if (typeof result === "object") AppToast.show({ type: "error", text: result.error });
      else if (result === "unavailable") setManual(false);
    } catch {
      AppToast.show({ type: "error", text: "无法写入 GNOME 快捷键" });
    } finally {
      setPending(false);
    }
  };

  if (!manual)
    return (
      <p className="mt-0.5 text-[11px] opacity-60">
        Wayland 下需在系统中允许全局快捷键。若桌面不支持授权，可在系统快捷键中绑定 aira-music
        --spotlight。
      </p>
    );
  return (
    <div className="mt-1 text-xs">
      <p className="text-ink/60">
        未检测到全局快捷键接口。可将右侧组合键写入 GNOME，改键后需重新写入。
      </p>
      <button
        className="mt-2 cursor-pointer rounded-md border border-ink/40 px-2 py-1 hover:opacity-60 disabled:opacity-50"
        type="button"
        disabled={pending}
        onClick={install}>
        {pending ? "等待确认…" : "写入 GNOME 快捷键"}
      </button>
    </div>
  );
}

const Shortcut: FC<ShortcutSettings> = ({ data, patchSettings, spotlightEnabled = true }) => {
  const [recording, setRecording] = useState<Nullable<(typeof actions)[number]>>(null);

  useEffect(() => {
    if (!recording) return;
    const handler = async (event: KeyboardEvent) => {
      if (event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Escape") {
        setRecording(null);
        return;
      }

      const binding = RendererShortcutConstants.fromEvent(event);
      if (!binding) return;
      const conflict = actions.find(
        (action) =>
          action !== recording &&
          RendererShortcutConstants.matchesEvent(event, data[action] ?? defaults[action])
      );
      if (conflict) {
        AppToast.show({
          type: "error",
          text: `与「${labels[conflict]}」的快捷键冲突`
        });
      } else {
        const shortcuts = { ...data, [recording]: binding };
        setRecording(null);
        if (recording !== "spotlight" || (await register(shortcuts))) patchSettings({ shortcuts });
        return;
      }
      setRecording(null);
    };
    // capture + stopPropagation：录制期间不触发已注册的全局快捷键
    window.addEventListener("keydown", handler, { capture: true });
    return () => window.removeEventListener("keydown", handler, { capture: true });
  }, [recording, data, patchSettings]);

  return (
    <Card title="快捷键" Icon={Keyboard} subTitle="Shortcuts">
      {actions.map((action) => {
        const isRecording = recording === action;
        return (
          <BaseItem key={action} icon={icons[action]}>
            <section className="flex items-center gap-3">
              <div className="min-w-0 flex-1">
                <h3 className="truncate text-sm font-semibold tracking-normal">{labels[action]}</h3>
                {action === "spotlight" && platform === "linux" && spotlightEnabled && (
                  <LinuxSpotlight binding={data.spotlight} />
                )}
              </div>
              <button
                className={cx(
                  `
                  h-7 min-w-24 shrink-0 rounded-md border px-3
                  text-xs font-semibold
                  transition-all duration-300 ease-in-out
                  cursor-pointer hover:opacity-50 active:scale-95
                `,
                  isRecording ? "border-primary animate-pulse" : "border-ink/50"
                )}
                type="button"
                aria-label={`修改${labels[action]}快捷键`}
                title={isRecording ? "按 Esc 取消" : "点击修改快捷键"}
                onClick={() => setRecording(isRecording ? null : action)}>
                {isRecording
                  ? "按下新的快捷键…"
                  : RendererFormat.shortcut(data[action] ?? defaults[action], platform)}
              </button>
            </section>
          </BaseItem>
        );
      })}
      <BaseItem icon={RotateCcw}>
        <section className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <h3 className="truncate text-sm font-semibold tracking-normal">恢复默认</h3>
            <p className="mt-0.5 line-clamp-2 text-[11px] leading-4">
              将以上所有快捷键恢复为默认绑定
            </p>
          </div>
          <button
            className={`
              h-7 shrink-0 rounded-md border border-ink/50 px-3
              text-xs font-semibold
              transition-all duration-300 ease-in-out
              cursor-pointer hover:opacity-50 active:scale-95
            `}
            type="button"
            onClick={async () => {
              setRecording(null);
              if (await register(RendererShortcutConstants.defaultBindings))
                patchSettings({ shortcuts: RendererShortcutConstants.defaultBindings });
            }}>
            恢复
          </button>
        </section>
      </BaseItem>
    </Card>
  );
};

export default memo(Shortcut);
