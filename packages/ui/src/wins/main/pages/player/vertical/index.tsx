import LyricVertical from "@/common/components/display/lyric-vertical";
import type { NeteaseSettingsModel } from "@/common/netease/models";

import Controls from "../shared/controls";
import Background from "../classic/background";
import { usePlayerLyrics } from "../shared/use-player-lyrics";

export default function PlayerVertical({
  appearance
}: {
  appearance: NeteaseSettingsModel["lyric"]["vertical"];
}) {
  const { lyrics, restore, trackId, controls } = usePlayerLyrics();
  return (
    <>
      <Background />
      <section className="wide-player vertical-player" data-immersed={controls.immersed}>
        <section
          className="lyric-view"
          aria-label="歌词"
          data-font={appearance.font}
          data-highlight={appearance.highlight}>
          <LyricVertical key={trackId} {...lyrics} showProgressLine={appearance.showProgressLine} />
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
