import { memo, type FC, useState, useEffect } from "react";
import {
  Cpu,
  Album,
  Search,
  BoomBox,
  Monitor,
  Palette,
  BellRing,
  PanelTop,
  BadgeInfo,
  PanelLeft,
  FlaskConical,
  AudioWaveform
} from "lucide-react";
import { platform } from "@/common/utils/platform";
import { RendererIPC } from "@mahiru/ipc/renderer";
import { useUINativeAvailable } from "@/common/hooks/use-ui-native-available";
import { NeteaseSettings, type NeteaseSettingsModel } from "@/common/netease/models";
import Card from "@/common/components/layout/card";
import AppToast from "@/common/components/display/toast";

import BaseGroup from "./base-group";
import ToggleRow from "./toggle-row";

const isDarwin = platform("darwin");

interface PreferenceSettings {
  data: NeteaseSettings["preference"];
  patchSettings: NormalFunc<[patch: Partial<NeteaseSettingsModel>]>;
}

type NativeWindowKey =
  | "nativeTray"
  | "nativeRadio"
  | "nativeMiniPlayer"
  | "nativeDesktopLyrics"
  | "nativeLyricCurrentOnly"
  | "nativeLyricInfoWhenLocked";

function NativeSoftwareRendering() {
  const [forced, setForced] = useState<boolean>();
  const [pending, setPending] = useState(false);
  useEffect(() => {
    const load = async () => {
      setForced(await RendererIPC.NormalChannel.send("invoke_ui_native_software", "get"));
    };
    void load().catch(() => AppToast.show({ type: "error", text: "无法读取原生渲染设置" }));
  }, []);
  const toggle = async () => {
    setPending(true);
    try {
      setForced(await RendererIPC.NormalChannel.send("invoke_ui_native_software", !forced));
    } catch {
      const current = await RendererIPC.NormalChannel.send(
        "invoke_ui_native_software",
        "get"
      ).catch(() => forced);
      setForced(current);
      AppToast.show({ type: "error", text: "原生进程重启失败，请检查渲染驱动" });
    } finally {
      setPending(false);
    }
  };
  return (
    <ToggleRow
      icon={Cpu}
      checked={!!forced}
      title="强制软件渲染（GPUI）"
      disabled={pending || forced === undefined}
      description="适用于虚拟机或显卡驱动不兼容的设备，可能增加 CPU 占用。切换会立即重启原生进程，窗口可能短暂闪烁"
      onClick={toggle}
    />
  );
}

function NativeWindowGroup({
  data,
  unavailable,
  patchSettings
}: PreferenceSettings & { unavailable: boolean }) {
  const toggle = (key: "nativeWindows" | NativeWindowKey) => () =>
    patchSettings({ preference: { ...data, [key]: !data[key] } });
  const item = (key: NativeWindowKey, title: string, description: string) => (
    <ToggleRow
      title={title}
      checked={data[key]}
      description={description}
      onClick={toggle(key)}
      disabled={
        !data.nativeWindows ||
        ((key === "nativeLyricInfoWhenLocked" || key === "nativeLyricCurrentOnly") &&
          !data.nativeDesktopLyrics)
      }
    />
  );
  return (
    <BaseGroup
      expand={data.nativeWindows}
      items={[
        <ToggleRow
          icon={BoomBox}
          title="使用 GPUI 渲染辅助窗口（实验性）"
          checked={data.nativeWindows}
          onClick={toggle("nativeWindows")}
          description={
            unavailable
              ? "原生服务暂不可用，将使用原有界面"
              : "分别选择使用 GPUI 的窗口，关闭总开关会保留下方选择"
          }
        />,
        item("nativeDesktopLyrics", "桌面歌词", "关闭后使用 Web 版桌面歌词"),
        item(
          "nativeLyricInfoWhenLocked",
          "歌词工具栏收起时显示歌曲信息",
          "锁定或自动隐藏工具栏时，原位保留封面、歌名和歌手"
        ),
        item("nativeLyricCurrentOnly", "仅显示当前歌词", "隐藏前后句，保留当前对唱、和声和译注"),
        item("nativeMiniPlayer", "迷你播放器", "关闭后使用 Web 版迷你播放器"),
        item(
          "nativeTray",
          "托盘菜单",
          platform("linux") ? "关闭后使用系统托盘菜单" : "关闭后使用 Web 版托盘菜单"
        ),
        item("nativeRadio", "Radio", "关闭后使用 Web 版 Radio")
      ]}
    />
  );
}

const Preference: FC<PreferenceSettings> = ({ data, patchSettings }) => {
  const unavailable = useUINativeAvailable() === false;
  return (
    <Card title="偏好" Icon={Palette} subTitle="Preference">
      <ToggleRow
        icon={Monitor}
        title="默认使用展示窗"
        checked={data.defaultUseDisplayWindow}
        description="从主窗口打开内容（歌单、歌手、专辑等页面）时优先分离到独立窗口"
        onClick={() =>
          patchSettings({
            preference: {
              ...data,
              defaultUseDisplayWindow: !data.defaultUseDisplayWindow
            }
          })
        }
      />
      <ToggleRow
        title="播放页波形进度条"
        icon={AudioWaveform}
        description="在全屏播放页显示随播放起伏的进度条"
        checked={data.useWavePlayerProgress}
        onClick={() =>
          patchSettings({
            preference: {
              ...data,
              useWavePlayerProgress: !data.useWavePlayerProgress
            }
          })
        }
      />
      <ToggleRow
        title="迷你播放器波形进度条"
        icon={AudioWaveform}
        description="在迷你播放器显示随播放起伏的进度条"
        checked={data.useWaveMiniPlayerProgress}
        onClick={() =>
          patchSettings({
            preference: {
              ...data,
              useWaveMiniPlayerProgress: !data.useWaveMiniPlayerProgress
            }
          })
        }
      />
      <ToggleRow
        icon={PanelLeft}
        title="使用简约版歌单、专辑和歌手页面"
        checked={!!data.useLegacyPlaylistLayout}
        description="以横向头部展示歌单、专辑和歌手，主窗口和展示窗同步生效"
        onClick={() =>
          patchSettings({
            preference: {
              ...data,
              useLegacyPlaylistLayout: !data.useLegacyPlaylistLayout
            }
          })
        }
      />
      <ToggleRow
        icon={FlaskConical}
        title="使用自建 TTML 补充歌词库（实验性）"
        checked={!!data.useExtraTTML}
        description="amll-ttml-db 查不到 TTML 时，使用由脚本抓取生成 TTML，效果不一定理想，可在主窗口歌词最下方单独重置某首歌曲的歌词"
        onClick={() =>
          patchSettings({
            preference: {
              ...data,
              useExtraTTML: !data.useExtraTTML
            }
          })
        }
      />
      <ToggleRow
        icon={BadgeInfo}
        title="在迷你播放器展示歌曲风格标签"
        checked={data.useMiniPlayerTrackStyleTag}
        description="在迷你播放器右边展示歌曲风格标签，会挤占一定的现实空间"
        onClick={() =>
          patchSettings({
            preference: {
              ...data,
              useMiniPlayerTrackStyleTag: !data.useMiniPlayerTrackStyleTag
            }
          })
        }
      />
      <ToggleRow
        icon={Search}
        title="Aira Spotlight"
        checked={data.nativeSpotlight !== false}
        onClick={() =>
          patchSettings({
            preference: { ...data, nativeSpotlight: data.nativeSpotlight === false }
          })
        }
        description={
          unavailable
            ? "原生窗口暂不可用，迷你播放器和灵动岛将打开原播放列表"
            : "用全局快捷键快速搜索播放队列。关闭后，迷你播放器和灵动岛改用原播放列表"
        }
      />
      {platform("linux") && <NativeSoftwareRendering />}
      <NativeWindowGroup data={data} unavailable={unavailable} patchSettings={patchSettings} />
      <ToggleRow
        title="切歌通知"
        icon={BellRing}
        checked={data.nativeNotifications}
        onClick={() =>
          patchSettings({ preference: { ...data, nativeNotifications: !data.nativeNotifications } })
        }
        description={
          unavailable
            ? isDarwin
              ? "原生窗口暂不可用，当前使用 macOS 系统切歌通知"
              : "原生窗口暂不可用，当前无法显示切歌通知"
            : isDarwin
              ? "关闭后使用 macOS 系统切歌通知"
              : "关闭后不再显示切歌通知"
        }
      />
      {isDarwin && (
        <ToggleRow
          icon={Album}
          title="Dock 图标显示专辑封面"
          checked={data.dockCoverEnabled}
          description="播放时在 Dock 显示当前专辑封面，暂停后恢复应用图标"
          onClick={() =>
            patchSettings({
              preference: { ...data, dockCoverEnabled: !data.dockCoverEnabled }
            })
          }
        />
      )}
      {isDarwin && (
        <ToggleRow
          title="灵动岛"
          icon={PanelTop}
          checked={data.dynamicIslandEnabled}
          description="在屏幕顶部显示当前歌曲，悬停后展开播放控制"
          onClick={() =>
            patchSettings({
              preference: { ...data, dynamicIslandEnabled: !data.dynamicIslandEnabled }
            })
          }
        />
      )}
      {isDarwin && data.dynamicIslandEnabled && (
        <ToggleRow
          icon={BellRing}
          title="灵动岛切歌提示"
          description="切换歌曲时短暂展开收起的灵动岛，显示新歌曲的信息"
          checked={data.dynamicIslandTrackNotification}
          onClick={() =>
            patchSettings({
              preference: {
                ...data,
                dynamicIslandTrackNotification: !data.dynamicIslandTrackNotification
              }
            })
          }
        />
      )}
      {isDarwin && data.dynamicIslandEnabled && (
        <ToggleRow
          icon={Monitor}
          title="优先使用内置刘海屏"
          checked={data.dynamicIslandPreferBuiltIn}
          description="有可用的内置刘海屏时优先显示在内屏，关闭后始终跟随系统主显示器"
          onClick={() =>
            patchSettings({
              preference: {
                ...data,
                dynamicIslandPreferBuiltIn: !data.dynamicIslandPreferBuiltIn
              }
            })
          }
        />
      )}
    </Card>
  );
};

export default memo(Preference);
