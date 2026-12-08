import { cx } from "@emotion/css";
import { memo, type FC } from "react";
import {
  Info,
  Type,
  Waves,
  Captions,
  AlignLeft,
  AudioLines,
  Highlighter,
  ArrowLeftRight
} from "lucide-react";
import { LyricMode } from "@/common/enum";
import Card from "@/common/components/layout/card";
import type { NeteaseSettingsModel, LyricAppearanceSettings } from "@/common/netease/models";

import BaseItem from "./base-item";
import ToggleRow from "./toggle-row";

interface PlayerSettingsProps {
  data: NeteaseSettingsModel["lyric"];
  patchSettings: NormalFunc<[patch: Partial<NeteaseSettingsModel>]>;
}

const modeOptions = [
  [LyricMode.Classic, "经典"],
  [LyricMode.Flow, "接唱"]
] as const;

const fontOptions = [
  ["system", "默认字体"],
  ["serif", "衬线"]
] as const;

const alignmentOptions = [
  ["voice", "跟随声部"],
  ["inset", "缩进"]
] as const;

const highlightOptions = [
  ["text", "文字色"],
  ["classic", "经典白"]
] as const;

const PlayerSettings: FC<PlayerSettingsProps> = ({ data, patchSettings }) => {
  const { mode } = data;
  const appearance = data[LyricMode.Flow];
  const update = (patch: Partial<LyricAppearanceSettings>) => {
    patchSettings({ lyric: { ...data, [LyricMode.Flow]: { ...appearance, ...patch } } });
  };

  return (
    <Card title="歌词与播放页" Icon={AudioLines}>
      <BaseItem icon={Captions}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">全屏播放页</h3>
          <Options
            label="全屏播放页"
            selected={data.mode}
            options={modeOptions}
            onChange={(mode) => patchSettings({ lyric: { ...data, mode } })}
          />
        </div>
      </BaseItem>
      {mode === LyricMode.Flow && (
        <>
          <BaseItem icon={Type}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">歌词字体</h3>
              <Options
                label="歌词字体"
                options={fontOptions}
                selected={appearance.font}
                onChange={(font) => update({ font })}
              />
            </div>
          </BaseItem>
          <BaseItem>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">左侧标题字体</h3>
              <Options
                label="左侧标题字体"
                options={fontOptions}
                selected={appearance.titleFont}
                onChange={(titleFont) => update({ titleFont })}
              />
            </div>
          </BaseItem>
          <BaseItem icon={AlignLeft}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">歌词对齐</h3>
              <Options
                label="歌词对齐"
                options={alignmentOptions}
                selected={appearance.nextAlign}
                onChange={(nextAlign) => update({ nextAlign })}
              />
            </div>
          </BaseItem>
          <BaseItem icon={Highlighter}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">歌词激活颜色</h3>
              <Options
                label="歌词激活颜色"
                options={highlightOptions}
                selected={appearance.highlight}
                onChange={(highlight) => update({ highlight })}
              />
            </div>
          </BaseItem>
          <ToggleRow
            icon={Waves}
            title="声迹波浪"
            description="在歌词后方显示随播放推进的波浪"
            checked={appearance.showTrace}
            onClick={() => update({ showTrace: !appearance.showTrace })}
          />
          <ToggleRow
            icon={Info}
            title="显示歌词来源"
            description="在歌词下方显示来源与署名"
            checked={appearance.showSource}
            onClick={() => update({ showSource: !appearance.showSource })}
          />
          <ToggleRow
            title="交换封面与歌词位置"
            icon={ArrowLeftRight}
            description="将封面和播放控制放到歌词右侧"
            checked={appearance.reverseLayout}
            onClick={() => update({ reverseLayout: !appearance.reverseLayout })}
          />
        </>
      )}
    </Card>
  );
};

function Options<T extends string>({
  onChange,
  label,
  options,
  selected
}: {
  selected: T;
  label: string;
  onChange: NormalFunc<[value: T]>;
  options: readonly (readonly [T, string])[];
}) {
  return (
    <div
      className="inline-flex flex-wrap gap-0.5 rounded-md bg-ink/5 p-0.5"
      role="group"
      aria-label={label}>
      {options.map(([value, text]) => (
        <button
          key={value}
          className={cx(
            "rounded-sm px-2.5 py-1.5 text-xs transition-colors focus-visible:outline-1",
            selected === value ? "bg-primary text-primary-text" : "hover:bg-ink/10"
          )}
          type="button"
          aria-pressed={selected === value}
          onClick={() => onChange(value)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export default memo(PlayerSettings);
