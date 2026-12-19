import { cx } from "@emotion/css";
import { Rows2, Columns3, ListMusic, PanelsTopLeft, MoveHorizontal } from "lucide-react";
import { LyricMode, lyricModeOptions } from "@/common/enum";
import { useSettings, settingsStoreSnapshot } from "@/common/store/settings";
import Popover from "@/common/components/display/popover";

const layoutIcons = {
  [LyricMode.Classic]: ListMusic,
  [LyricMode.Flow]: Rows2,
  [LyricMode.Ribbon]: MoveHorizontal,
  [LyricMode.Vertical]: Columns3
};

export default function LayoutSwitch({ className }: { className?: string }) {
  const settings = useSettings();
  return (
    <Popover
      className={cx(
        "surface-border flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm transition-colors hover:bg-ink/10 focus-visible:outline-1 active:scale-98 aria-expanded:bg-ink aria-expanded:text-inverse-ink",
        className
      )}
      align="end"
      label="切换歌词排版"
      placement="top"
      panelClassName="min-w-36"
      items={lyricModeOptions.map(([mode, label]) => ({
        label,
        icon: layoutIcons[mode],
        checked: mode === settings.lyric.mode,
        onSelect: () => {
          if (mode === settings.lyric.mode) return;
          settingsStoreSnapshot().updateSettings({
            ...settings,
            lyric: { ...settings.lyric, mode }
          });
        }
      }))}>
      <PanelsTopLeft className="size-3.5" aria-hidden />
    </Popover>
  );
}
