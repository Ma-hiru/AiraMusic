import { useAtom, useAtomValue } from "jotai";
import { memo, type FC, useMemo, useEffect } from "react";
import { RendererCache } from "@/common/lib/cache";
import { useSettings } from "@/common/store/settings";
import { useMonet } from "@/common/hooks/use-monet-rust";
import { playModalAtom } from "@/wins/main/atoms/layout";
import { NeteaseServicesImage } from "@/common/netease/services";
import { playerBackgroundCoverAtom } from "@/wins/main/atoms/theme";
import { NeteaseSettings, NeteaseNetworkImage } from "@/common/netease/models";
import RendererPlayerHandle from "@/wins/main/lib/handle";
import AcrylicBackground from "@/common/components/display/acrylic-background";

const Background: FC<object> = () => {
  const [backgroundCover, setBackgroundCover] = useAtom(playerBackgroundCoverAtom);
  const playModal = useAtomValue(playModalAtom);
  const player = RendererPlayerHandle.usePlayer();
  const settings = useSettings();
  const resolvedBackgroundCover = useMemo(
    () => RendererCache.service.read.updateKey(backgroundCover),
    [backgroundCover]
  );
  const { colors } = useMonet({ url: playModal ? resolvedBackgroundCover : undefined });

  const paused = useMemo(() => {
    // player 不可见时 暂停
    if (!playModal) return true;
    if (settings.performance.playerFluidWithPlaying) {
      return !player.playing;
    }
    return false;
  }, [playModal, player.playing, settings.performance.playerFluidWithPlaying]);

  useEffect(() => {
    setBackgroundCover((cover) => RendererCache.service.read.updateKey(cover));
  }, [setBackgroundCover]);

  useEffect(() => {
    if (!backgroundCover || !backgroundCover.startsWith("http")) return;
    if (resolvedBackgroundCover !== backgroundCover) return;
    requestIdleCallback(() => {
      const cover = NeteaseNetworkImage.fromURL(backgroundCover);
      return NeteaseServicesImage.download(cover);
    });
  }, [backgroundCover, resolvedBackgroundCover]);

  return (
    <AcrylicBackground
      className="absolute inset-0"
      blur={60}
      saturate={3}
      opacity={0.4}
      brightness={0.4}
      fluidPaused={paused}
      themeColors={colors?.coverColors}
      src={resolvedBackgroundCover ?? undefined}
      fluid={settings.performance.usePlayerFluid}
      fluidMode={settings.performance.forceCssFluid ? "css" : "shader"}
      fluidSpeed={NeteaseSettings.fluidSpeedMultiplier(settings.performance.playerFluidSpeed)}
    />
  );
};

export default memo(Background);
