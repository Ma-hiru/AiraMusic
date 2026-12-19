import { cx } from "@emotion/css";
import { useAtom, useAtomValue } from "jotai";
import { memo, type FC, useState, useEffect } from "react";
import { Maximize, Minimize, ListMusic } from "lucide-react";
import { playModalAtom, playerLyricImmersiveAtom } from "@/wins/main/atoms/layout";
import type { LyricAppearanceSettings } from "@/common/netease/models";

import Lyric from "./lyric";
import Meta from "../classic/meta";
import Cover from "../classic/cover";
import Title from "../classic/title";
import Control from "../classic/control";
import Progress from "../classic/progress";
import Spectrum from "../classic/spectrum";
import LayoutSwitch from "../layout-switch";
import Background from "../classic/background";
import LyricChange from "../classic/lyric-change";

const actionClass =
  "surface-border flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-sm transition-colors hover:bg-ink/10 focus-visible:outline-1 active:scale-98";

interface PlayerImmersiveProps {
  appearance: LyricAppearanceSettings;
}

const PlayerImmersive: FC<PlayerImmersiveProps> = ({ appearance }) => {
  const open = useAtomValue(playModalAtom);
  const [immersed, setImmersed] = useAtom(playerLyricImmersiveAtom);
  const [showList, setShowList] = useState(false);
  const ImmersionIcon = immersed ? Minimize : Maximize;

  useEffect(() => {
    if (!open) setImmersed(false);
  }, [open, setImmersed]);
  useEffect(() => () => setImmersed(false), [setImmersed]);

  return (
    <>
      <Background />
      <section
        className="immersive-player"
        data-immersed={immersed}
        data-reversed={appearance.reverseLayout}>
        <div className="immersive-player__content">
          {!immersed && (
            <aside className="immersive-player__album" aria-label="当前曲目和播放控制">
              <Cover className="immersive-player__cover" />
              <div className="immersive-player__info mt-1!">
                <Title
                  className="w-full text-left! text-[clamp(1rem,2.1vw,1.7rem)]"
                  serif={appearance.titleFont === "serif"}
                  simple
                />
                <Meta className="mt-1 -mb-1 text-sm" serif={appearance.titleFont === "serif"} />
              </div>
              <div className="immersive-player__controls">
                <Progress serif={appearance.titleFont === "serif"} />
                <Control showProgress={false} itemClassName="size-5! lg:size-6!" />
              </div>
              <div className="immersive-player__spectrum">
                <Spectrum className="w-full" />
              </div>
            </aside>
          )}
          <section className="immersive-player__lyrics" aria-label="歌词">
            <Lyric
              showList={showList}
              appearance={appearance}
              showRestore={!immersed}
              showSource={!immersed && appearance.showSource}
            />
            <div className="immersive-player__lyric-actions">
              <div className="immersive-player__lyric-change">
                <LyricChange />
              </div>
              <button
                className={cx(actionClass, showList && "bg-ink text-inverse-ink")}
                type="button"
                aria-label="歌词列表"
                aria-pressed={showList}
                title={showList ? "返回播放歌词" : "歌词列表"}
                onClick={() => setShowList((current) => !current)}>
                <ListMusic className="size-3.5" aria-hidden />
              </button>
              <LayoutSwitch />
              <button
                className={cx(actionClass, immersed && "bg-ink text-inverse-ink")}
                type="button"
                aria-label="沉浸模式"
                aria-pressed={immersed}
                title={immersed ? "退出沉浸模式" : "沉浸模式"}
                onClick={() => setImmersed((current) => !current)}>
                <ImmersionIcon className="size-3.5" aria-hidden />
              </button>
            </div>
          </section>
        </div>
      </section>
    </>
  );
};

export default memo(PlayerImmersive);
