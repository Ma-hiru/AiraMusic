import { memo, type FC, useLayoutEffect } from "react";
import { LyricMode } from "@/common/enum";
import { RendererWindow } from "@/common/lib/window";
import { useSettings } from "@/common/store/settings";
import { platform_when } from "@/common/utils/platform";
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
  const { playerModal, containerRef, playerFullscreen } = usePlayerFullscreen();

  useLayoutEffect(() => {
    platform_when("darwin", () => {
      const win = RendererWindow.current;
      win.auto_hidden_traffic_light = !playerModal;
      // 播放页跟随沉浸状态，退出后立即恢复焦点规则。首屏挂载时可能已错过 focus 事件。
      win.traffic_light(playerModal ? !playerFullscreen : document.hasFocus());
    });
  }, [playerFullscreen, playerModal]);

  return (
    <div ref={containerRef} className="w-screen h-screen relative">
      <Background />
      <Layout />
    </div>
  );
};

export default memo(PlayerPage);
