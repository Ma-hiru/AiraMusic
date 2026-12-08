import { memo, type FC } from "react";
import { LyricMode } from "@/common/enum";
import { useSettings } from "@/common/store/settings";
import { usePlayerFullscreen } from "@/wins/main/hooks/use-player-fullscreen";

import PlayerClassic from "./classic";
import PlayerImmersive from "./immersive";

export const PlayerPage: FC = () => {
  const { containerRef } = usePlayerFullscreen();
  const { lyric } = useSettings();
  return (
    <div ref={containerRef} className="w-screen h-screen relative">
      {lyric.mode === LyricMode.Classic ? (
        <PlayerClassic />
      ) : (
        <PlayerImmersive appearance={lyric[LyricMode.Flow]} />
      )}
    </div>
  );
};

export default memo(PlayerPage);
