import LyricRibbon from "@/common/components/display/lyric-ribbon";
import type { LyricAppearanceSettings } from "@/common/netease/models";

import Controls from "../shared/controls";
import Background from "../classic/background";
import { usePlayerLyrics } from "../shared/use-player-lyrics";

export default function PlayerRibbon({ appearance }: { appearance: LyricAppearanceSettings }) {
  const { hold, locate, lyrics, restore, trackId, controls } = usePlayerLyrics();
  return (
    <>
      <Background />
      <section className="wide-player ribbon-player" data-immersed={controls.immersed}>
        <section
          className="lyric-view"
          aria-label="歌词"
          data-font={appearance.font}
          data-highlight={appearance.highlight}>
          <LyricRibbon key={trackId} {...lyrics} onHold={hold} onScrub={locate} />
        </section>
        <Controls
          restore={restore}
          controls={controls}
          appearance={appearance}
          tips={lyrics.lyric?.tips}
        />
      </section>
    </>
  );
}
