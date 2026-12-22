import { useAtom, useAtomValue } from "jotai";
import { memo, type FC, useMemo, useEffect } from "react";
import { RendererCache } from "@/common/lib/cache";
import { useMonet } from "@/common/hooks/use-monet";
import { useSettings } from "@/common/store/settings";
import { NeteaseServicesImage } from "@/common/netease/services";
import { playerBackgroundCoverAtom } from "@/wins/main/atoms/theme";
import { NeteaseSettings, NeteaseNetworkImage } from "@/common/netease/models";
import { playModalAtom, playerLyricImmersiveAtom } from "@/wins/main/atoms/layout";
import RendererPlayerHandle from "@/wins/main/lib/handle";
import AcrylicBackground from "@/common/components/display/acrylic-background";

const Background: FC<object> = () => {
  const [backgroundCover, setBackgroundCover] = useAtom(playerBackgroundCoverAtom);
  const playModal = useAtomValue(playModalAtom);
  const immersed = useAtomValue(playerLyricImmersiveAtom);
  const player = RendererPlayerHandle.usePlayer();
  const settings = useSettings();
  // 沉浸时封面控件已卸载，改用播放器解析好的封面，切歌仍能更新背景。
  const cover = (immersed && player.current.cover?.src) || backgroundCover;
  const resolvedBackgroundCover = useMemo(
    () => RendererCache.service.read.updateKey(cover),
    [cover]
  );
  const { colors } = useMonet({ url: playModal ? resolvedBackgroundCover : undefined });

  useEffect(() => {
    setBackgroundCover((cover) => RendererCache.service.read.updateKey(cover));
  }, [setBackgroundCover]);

  useEffect(() => {
    if (!playModal || !backgroundCover?.startsWith("http")) return;
    if (resolvedBackgroundCover !== backgroundCover) return;
    const idle = requestIdleCallback(() => {
      const cover = NeteaseNetworkImage.fromURL(backgroundCover);
      return NeteaseServicesImage.download(cover);
    });
    return () => cancelIdleCallback(idle);
  }, [backgroundCover, playModal, resolvedBackgroundCover]);

  return (
    <AcrylicBackground
      className="absolute! inset-0"
      blur={60}
      saturate={3}
      opacity={0.4}
      brightness={0.4}
      suspended={!playModal}
      themeColors={colors?.coverColors}
      src={resolvedBackgroundCover ?? undefined}
      fluid={settings.performance.usePlayerFluid}
      fluidMode={settings.performance.forceCssFluid ? "css" : "shader"}
      fluidPaused={settings.performance.playerFluidWithPlaying && !player.playing}
      fluidSpeed={NeteaseSettings.fluidSpeedMultiplier(settings.performance.playerFluidSpeed)}
      onLoaded={
        immersed && resolvedBackgroundCover && resolvedBackgroundCover !== backgroundCover
          ? () => setBackgroundCover(resolvedBackgroundCover)
          : undefined
      }
    />
  );
};

export default memo(Background);
