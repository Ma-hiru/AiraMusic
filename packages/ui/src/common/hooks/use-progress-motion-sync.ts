import { useAnimate } from "motion/react";
import { useProgressSync } from "@/common/hooks/use-progress-sync";

export function useProgressMotionSync(props: {
  track: Optional<NeteaseTrackModel>;
  onUpdate: NormalFunc<[percent: number]>;
}) {
  const [percentScope, percentAnimate] = useAnimate();
  const [bufferScope, bufferAnimate] = useAnimate();
  const sync = useProgressSync({
    ...props,
    onSync: ({ buffer, percent }, immediate) => {
      // 轨道本身始终等宽，由外层圆角裁切。只移动右端，避免逐帧排版或压扁圆角。
      const duration = immediate || document.hidden ? 0 : 1;
      if (percent !== undefined && percentScope.current) {
        percentAnimate(
          percentScope.current,
          { transform: `translateX(${percent - 100}%)` },
          { duration, ease: "linear" }
        );
      }
      if (buffer !== undefined && bufferScope.current) {
        bufferAnimate(
          bufferScope.current,
          { transform: `translateX(${buffer - 100}%)` },
          { duration: buffer <= 1 ? 0 : duration, ease: "linear" }
        );
      }
    }
  });

  return { ...sync, percentScope, bufferScope };
}
