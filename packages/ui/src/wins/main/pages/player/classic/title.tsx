import { cx, css } from "@emotion/css";
import { memo, type FC, useMemo } from "react";
import Marquee from "@/common/components/display/marquee";
import RendererPlayerHandle from "@/wins/main/lib/handle";

interface TitleProps {
  serif?: boolean;
  simple?: boolean;
  className?: string;
}

const Title: FC<TitleProps> = ({ className, serif, simple }) => {
  const { tsTitle, subTitle, mainTitle, aliasTitle, subTitleLonger } = useTrackTitle(simple);
  return (
    <section
      className={cx(
        "flex flex-col justify-end text-center contain-layout select-text",
        className,
        serif &&
          css`
            font-family: "Songti SC", "Noto Serif CJK SC", "Yu Mincho", SimSun, serif;
          `
      )}>
      {tsTitle}
      {mainTitle}
      {subTitleLonger ? (
        <>
          {aliasTitle}
          {subTitle}
        </>
      ) : (
        <>
          {subTitle}
          {aliasTitle}
        </>
      )}
    </section>
  );
};

export default memo(Title);

const useTrackTitle = (simple?: boolean) => {
  const player = RendererPlayerHandle.usePlayer();
  const track = player.current.track?.detail;
  const ts = track?.translate;
  const alias = track?.aliaName;
  const title = track?.splitTitle?.();
  const subTitleLonger = (title?.sub ?? "").length > (alias || "").length;

  const tsTitle = useMemo(() => {
    if (simple) return null;
    return (
      <Marquee
        className="opacity-50 text-[70%] leading-normal"
        as="h2"
        text={ts}
        options={{
          speed: 15,
          pingPong: true,
          pauseOnHover: true,
          gapDuration: 2_500
        }}
      />
    );
  }, [ts, simple]);

  const mainTitle = useMemo(() => {
    return (
      <Marquee
        className="font-bold leading-normal"
        as="h1"
        text={title?.main}
        options={{
          speed: 10,
          pingPong: true,
          pauseOnHover: true,
          gapDuration: 2_500
        }}
      />
    );
  }, [title?.main]);

  const subTitle = useMemo(() => {
    if (!title?.sub || simple) return null;
    return (
      <Marquee
        className="opacity-50 text-[65%] leading-normal"
        as="h3"
        text={title.sub}
        options={{
          speed: 15,
          pingPong: true,
          pauseOnHover: true,
          gapDuration: 2_500
        }}
      />
    );
  }, [simple, title?.sub]);

  const aliasTitle = useMemo(() => {
    if ((!alias && !simple) || (!alias && !title?.sub && !ts)) return null;
    return (
      <Marquee
        className={cx("opacity-50 text-[65%] leading-normal", simple && "text-[70%]")}
        as="h3"
        text={simple ? [ts, alias, title?.sub].filter(Boolean).join(" / ") : alias}
        options={{
          speed: 15,
          pingPong: true,
          pauseOnHover: true,
          gapDuration: 2_500
        }}
      />
    );
  }, [alias, simple, title?.sub, ts]);

  return { subTitle, aliasTitle, subTitleLonger, tsTitle, mainTitle };
};
