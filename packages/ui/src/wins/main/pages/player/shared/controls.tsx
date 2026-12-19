import { cx } from "@emotion/css";
import { Maximize, Minimize, ListMusic } from "lucide-react";
import type { LyricAppearanceSettings } from "@/common/netease/models";

import Meta from "../classic/meta";
import Cover from "../classic/cover";
import Title from "../classic/title";
import Control from "../classic/control";
import Progress from "../classic/progress";
import LayoutSwitch from "../layout-switch";
import LyricChange from "../classic/lyric-change";
import type { usePlayerLyrics } from "./use-player-lyrics";

interface Props {
  tips?: string;
  appearance: LyricAppearanceSettings;
  restore: ReturnType<typeof usePlayerLyrics>["restore"];
  controls: ReturnType<typeof usePlayerLyrics>["controls"];
}
const actionClass =
  "surface-border flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm transition-colors hover:bg-ink/10 focus-visible:outline-1 active:scale-98";

export default function Controls({ tips, restore, controls, appearance }: Props) {
  const { setImmersed, setShowList, immersed, showList } = controls;
  const ImmersionIcon = immersed ? Minimize : Maximize;
  const serif = appearance.titleFont === "serif";
  return (
    <>
      {!immersed && (
        <>
          {(restore || (appearance.showSource && tips)) && (
            <div className="wide-player__source">
              {appearance.showSource && tips && <p title={tips}>{tips}</p>}
              {restore}
            </div>
          )}
          <Progress serif={serif} />
        </>
      )}
      <footer className="wide-player__footer" aria-label="播放控制和歌词选项">
        {!immersed && (
          <>
            <aside className="wide-player__record">
              <Cover className="wide-player__cover" />
              <div className="min-w-0">
                <Title className="w-full text-left! text-base" serif={serif} simple />
                <Meta className="wide-player__meta mt-1 text-sm" serif={serif} />
              </div>
            </aside>
            <Control
              className="mt-0!"
              showProgress={false}
              itemClassName="size-5! lg:size-6!"
              containerClassName="wide-player__transport"
            />
          </>
        )}
        <div className="wide-player__actions">
          <LyricChange />
          <button
            className={cx(actionClass, showList && "bg-ink text-inverse-ink")}
            type="button"
            aria-label="歌词列表"
            aria-pressed={showList}
            title={showList ? "返回播放歌词" : "歌词列表"}
            onClick={() => setShowList((v) => !v)}>
            <ListMusic className="size-3.5" aria-hidden />
          </button>
          <LayoutSwitch />
          <button
            className={cx(actionClass, immersed && "bg-ink text-inverse-ink")}
            type="button"
            aria-label="沉浸模式"
            aria-pressed={immersed}
            title={immersed ? "退出沉浸模式" : "沉浸模式"}
            onClick={() => setImmersed((v) => !v)}>
            <ImmersionIcon className="size-3.5" aria-hidden />
          </button>
        </div>
      </footer>
    </>
  );
}
