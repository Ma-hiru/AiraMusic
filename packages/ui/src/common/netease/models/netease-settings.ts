import { LyricMode, TrackQuality } from "@/common/enum";
import { type ShortcutBindingMap, RendererShortcutConstants } from "@/common/constants/shortcut";

export interface LyricAppearanceSettings {
  showTrace: boolean;
  showSource: boolean;
  reverseLayout: boolean;
  font: "serif" | "system";
  nextAlign: "inset" | "voice";
  highlight: "text" | "classic";
  titleFont: "serif" | "system";
}

type LyricSettings = {
  mode: LyricMode;
  [LyricMode.Flow]: LyricAppearanceSettings;
  [LyricMode.Classic]: Record<string, never>;
  [LyricMode.Ribbon]: LyricAppearanceSettings;
  [LyricMode.Vertical]: LyricAppearanceSettings & { showProgressLine: boolean };
};

export interface NeteaseSettingsModel {
  lyric: LyricSettings;
  shortcuts: ShortcutBindingMap;
  trackQuality: {
    uid: number;
    quality: TrackQuality;
  };
  performance: {
    spectrumFps: number;
    barSpectrum: boolean;
    useHomeFluid: boolean;
    forceCssFluid: boolean;
    homeFluidSpeed: number;
    windowPreload: boolean;
    playerSpectrum: boolean;
    usePlayerFluid: boolean;
    playerFluidSpeed: number;
    homeFluidWithPlaying: boolean;
    playerFluidWithPlaying: boolean;
  };
  preference: {
    useWavePlayerProgress: boolean;
    defaultUseDisplayWindow: boolean;
    useWaveMiniPlayerProgress: boolean;
    /** 使用简约版歌单、专辑和歌手页面，未设置时使用详细版 */
    useLegacyPlaylistLayout?: boolean;
    /**
     * 实验性：amll-ttml-db 查不到时，回退到本仓库 `ttml` 分支的补充库
     * 补充库含翻译与逐字罗马音，但由抓取脚本生成，稳定性未经验证
     */
    useExtraTTML?: boolean;
    /** macOS 菜单栏胶囊：是否显示 */
    trayCapsuleEnabled: boolean;
    /** macOS 菜单栏胶囊：歌词视口宽度（pt） */
    trayCapsuleWidth: number;
    /** 使用 GPUI 渲染托盘、桌面歌词、迷你播放器和 Radio */
    nativeWindows: boolean;
    /** 各窗口的选择独立保存，总开关关闭时不重置。 */
    nativeTray: boolean;
    nativeRadio: boolean;
    nativeSpotlight: boolean;
    nativeMiniPlayer: boolean;
    nativeDesktopLyrics: boolean;
    nativeLyricCurrentOnly: boolean;
    nativeLyricInfoWhenLocked: boolean;
    /** macOS Dock 图标：播放时显示专辑封面 */
    dockCoverEnabled: boolean;
    nativeNotifications: boolean;
    /** macOS 灵动岛 */
    dynamicIslandEnabled: boolean;
    /** 多屏时优先使用有实体刘海的内置显示器。 */
    dynamicIslandPreferBuiltIn: boolean;
    /** 收起时切换歌曲，临时展开灵动岛。 */
    dynamicIslandTrackNotification: boolean;
    /** 使用迷你播放器时，是否展示歌曲风格标签 */
    useMiniPlayerTrackStyleTag: boolean;
  };
}

const defaultLyricAppearance: LyricAppearanceSettings = {
  showSource: true,
  showTrace: false,
  reverseLayout: false,
  font: "system",
  titleFont: "system",
  nextAlign: "voice",
  highlight: "text"
};

export const defaultSettings: NeteaseSettingsModel = {
  lyric: {
    mode: LyricMode.Classic,
    [LyricMode.Classic]: {},
    [LyricMode.Flow]: { ...defaultLyricAppearance },
    [LyricMode.Ribbon]: { ...defaultLyricAppearance },
    [LyricMode.Vertical]: { ...defaultLyricAppearance, font: "serif", showProgressLine: false }
  },
  trackQuality: {
    uid: 0,
    quality: TrackQuality.h
  },
  performance: {
    barSpectrum: true,
    playerSpectrum: true,
    spectrumFps: 30,
    windowPreload: true,
    useHomeFluid: true,
    forceCssFluid: false,
    homeFluidSpeed: 2,
    homeFluidWithPlaying: false,
    usePlayerFluid: true,
    playerFluidSpeed: 2,
    playerFluidWithPlaying: true
  },
  preference: {
    defaultUseDisplayWindow: false,
    useWavePlayerProgress: true,
    useWaveMiniPlayerProgress: true,
    useExtraTTML: false,
    trayCapsuleEnabled: true,
    trayCapsuleWidth: 150,
    dockCoverEnabled: true,
    nativeWindows: true,
    nativeDesktopLyrics: true,
    nativeMiniPlayer: true,
    nativeTray: true,
    nativeRadio: true,
    nativeLyricInfoWhenLocked: true,
    nativeLyricCurrentOnly: false,
    nativeSpotlight: true,
    nativeNotifications: true,
    dynamicIslandEnabled: true,
    dynamicIslandPreferBuiltIn: true,
    dynamicIslandTrackNotification: true,
    useMiniPlayerTrackStyleTag: true
  },
  shortcuts: RendererShortcutConstants.defaultBindings
};

export class NeteaseSettings implements NeteaseSettingsModel {
  trackQuality;
  performance;
  preference;
  shortcuts;
  lyric: LyricSettings;

  constructor(props: NeteaseSettingsModel) {
    this.trackQuality = props.trackQuality;
    // 兼容旧版本持久化数据：缺失的性能项回填默认值
    this.performance = { ...defaultSettings.performance, ...props.performance };
    this.preference = { ...defaultSettings.preference, ...props.preference };
    const defaults = defaultSettings.lyric;
    const mode = props.lyric?.mode;
    // 各版式独立持久化。旧配置只有接唱，不能把它的字体等偏好覆盖到其他版式。
    const appearance = <K extends Exclude<LyricMode, LyricMode.Classic>>(key: K) => ({
      ...defaults[key],
      ...props.lyric?.[key]
    });
    this.lyric = {
      ...defaults,
      mode: Object.values(LyricMode).includes(mode) ? mode : defaults.mode,
      [LyricMode.Flow]: appearance(LyricMode.Flow),
      [LyricMode.Ribbon]: appearance(LyricMode.Ribbon),
      [LyricMode.Vertical]: appearance(LyricMode.Vertical)
    };
    // 兼容旧版本持久化数据：缺失的动作回填默认快捷键
    this.shortcuts = { ...RendererShortcutConstants.defaultBindings, ...props.shortcuts };
  }

  static readonly default = new NeteaseSettings(defaultSettings);

  /** 档位 5 对应渲染器的 1 倍速度 */
  static fluidSpeedMultiplier(level: number): number {
    return level / 5;
  }

  static fromObject(settings: NeteaseSettingsModel) {
    return new NeteaseSettings(settings);
  }
}
