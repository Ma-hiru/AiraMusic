import { cx, css } from "@emotion/css";
import { Info, Heart, MessageSquare, type LucideIcon } from "lucide-react";
import { memo, type FC, useState, useEffect, useCallback, type ReactNode } from "react";
import { useHeart } from "@/common/hooks/use-heart";
import { RendererFormat } from "@/common/lib/format";
import { RendererWindow } from "@/common/lib/window";
import { CommentSort, CommentType } from "@/common/enum";
import { RendererIPCMessageBus } from "@/common/lib/bus";
import { NeteaseAPITrack, NeteaseAPIComment } from "@/common/netease/api";
import { useUserTrackManager } from "@/common/hooks/use-user-track-manager";
import RendererPlayerHandle from "@/wins/main/lib/handle";
import AppModal, { createTrackInfoModal } from "@/common/components/display/modal";

interface ArtistProps {
  serif?: boolean;
  className?: string;
}

const Meta: FC<ArtistProps> = ({ className, serif }) => {
  const player = RendererPlayerHandle.usePlayer();
  const quality = player.current.audio?.quality;
  const track = player.current.track?.detail;
  const [redCount, setRedCount] = useState<Nullable<number>>(null);
  const [commentCount, setCommentCount] = useState<Nullable<number>>(null);
  const { heartManager } = useUserTrackManager();
  const { checkLiked, likedChange } = useHeart(heartManager);

  const starTrack = useCallback(() => {
    const liked = likedChange(track);
    if (liked) setRedCount((r) => (r ?? 1) - 1);
  }, [likedChange, track]);

  const openComment = useCallback(async () => {
    if (!track) return;
    await RendererWindow.comment.reactReadyAwait();
    RendererIPCMessageBus.comment.deliver({
      id: track.id,
      type: "track"
    });
  }, [track]);

  const openTrackInfo = useCallback(() => {
    const track = RendererPlayerHandle.player.current.track;
    if (!track) return;
    return AppModal._create(createTrackInfoModal, { track });
  }, []);

  useEffect(() => {
    const id = track?.id;
    if (!id) {
      setCommentCount(null);
      setRedCount(null);
      return;
    }

    let cancel = false;
    NeteaseAPITrack.redCount(id)
      .then((res) => {
        if (cancel) return;
        setRedCount(res.data.count);
      })
      .catch(() => {
        if (cancel) return;
        setRedCount(null);
      });
    NeteaseAPIComment.get({
      id,
      type: CommentType.Song,
      pageSize: 1,
      pageNo: 1,
      sortType: CommentSort.Recommend
    })
      .then((res) => {
        if (cancel) return;
        setCommentCount(res.data.totalCount);
      })
      .catch(() => {
        if (cancel) return;
        setCommentCount(null);
      });

    return () => {
      cancel = true;
    };
  }, [track?.id]);

  return (
    <section
      className={cx(
        "relative flex flex-row justify-between gap-1 items-center flex-nowrap contain-layout",
        className,
        serif &&
          css`
            font-family: "Songti SC", "Noto Serif CJK SC", "Yu Mincho", SimSun, serif;
          `
      )}>
      <div className="flex-1 flex justify-start gap-1.5">
        <MetaTag
          label={quality}
          onClick={openTrackInfo}
          children={
            <Info className="block size-3 shrink-0 xl:size-4 -top-px" color="currentColor" />
          }
        />
      </div>
      <div className={cx("shrink-0 flex justify-center items-center gap-1")}>
        <MetaTag
          className={cx(redCount === null && "bg-transparent!")}
          icon={Heart}
          color={checkLiked(track) ? "currentColor" : undefined}
          fill={checkLiked(track) ? "currentColor" : "transparent"}
          label={redCount !== null ? RendererFormat.count(redCount) : undefined}
          onClick={starTrack}
        />
        <MetaTag
          className={cx(commentCount === null && "bg-transparent!")}
          icon={MessageSquare}
          label={RendererFormat.count(commentCount)}
          onClick={openComment}
        />
      </div>
    </section>
  );
};

export default memo(Meta);

const MetaTag = ({
  className,
  onClick,
  fill,
  color,
  label,
  noFill,
  children,
  icon: Icon
}: {
  fill?: string;
  color?: string;
  noFill?: boolean;
  icon?: LucideIcon;
  className?: string;
  children?: ReactNode;
  onClick?: NormalFunc;
  label?: number | string;
}) => {
  return (
    <section
      className={cx(
        "inline-flex items-center gap-1 bg-ink/30 rounded-sm px-1.25 py-px",
        "leading-none hover:opacity-50 active:scale-98 cursor-pointer",
        "ease-in-out duration-300 transition-all",
        className
      )}
      onClick={onClick}>
      {Icon && (
        <Icon
          className="block size-3 shrink-0 xl:size-3.5 relative -top-px"
          fill={noFill ? undefined : (fill ?? "currentColor")}
          color={noFill ? undefined : (color ?? "currentColor")}
        />
      )}
      {children}
      {label !== undefined && <span className="text-[75%] leading-tight">{label}</span>}
    </section>
  );
};
