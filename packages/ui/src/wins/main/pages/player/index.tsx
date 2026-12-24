import { memo, type FC } from "react";
import { LyricMode } from "@/common/enum";
import { useSettings } from "@/common/store/settings";
import { usePlayerFullscreen } from "@/wins/main/hooks/use-player-fullscreen";

import PlayerRibbon from "./ribbon";
import PlayerClassic from "./classic";
import PlayerVertical from "./vertical";
import PlayerImmersive from "./immersive";
import LayoutSwitch from "./layout-switch";
import Background from "./classic/background";

function Layout() {
  const { lyric } = useSettings();
  switch (lyric.mode) {
    case LyricMode.Flow:
      return <PlayerImmersive appearance={lyric.flow} />;
    case LyricMode.Ribbon:
      return <PlayerRibbon appearance={lyric.ribbon} />;
    case LyricMode.Vertical:
      return <PlayerVertical appearance={lyric.vertical} />;
    default:
      return (
        <>
          <PlayerClassic />
          <LayoutSwitch className="absolute right-8 bottom-3" />
        </>
      );
  }
}

export const PlayerPage: FC = () => {
  const { containerRef } = usePlayerFullscreen();
  return (
    <div ref={containerRef} className="w-screen h-screen relative">
      <Background />
      <Layout />
    </div>
  );
};

export default memo(PlayerPage);
