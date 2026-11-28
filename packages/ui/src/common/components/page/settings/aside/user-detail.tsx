import { cx } from "@emotion/css";
import { LogIn, LogOut, UserRound } from "lucide-react";
import { memo, type FC, useMemo, useState, useEffect } from "react";
import { RendererIdle } from "@/common/lib/idle";
import { RendererFormat } from "@/common/lib/format";
import { getCityNameByCode } from "@/common/utils/city-code";
import { NeteaseUser, NeteaseNetworkImage } from "@/common/netease/models";
import Card from "@/common/components/layout/card";
import NeteaseImage from "@/common/components/display/image/netease-image";

import MiniStat from "./mini-stat";

interface UserDetailProps {
  login: NormalFunc;
  logout: NormalFunc;
  user: Nullable<NeteaseUser>;
}

const UserDetail: FC<UserDetailProps> = ({ user, login, logout }) => {
  const [city, setCity] = useState<Nullable<string>>(null);
  const [heartNumber, setHeartNumber] = useState(0);
  const profileSignature = user?.profile.signature || "暂无签名";
  const profileName = user?.profile.nickname ?? user?.profile.userId ?? "未登录";
  const avatar = useMemo(() => NeteaseNetworkImage.fromUserAvatar(user)?.setSize(150), [user]);
  const joinTime = RendererFormat.yearsAndDays(user?.profile.createTime);
  const fans = user?.profile.followeds ?? 0;
  const primaryVipPackage = useMemo(() => user?.vipPackages?.[0] ?? null, [user?.vipPackages]);
  const vipLabel = useMemo(() => {
    let text = RendererFormat.vipText(primaryVipPackage?.vipCode);
    if (primaryVipPackage?.vipLevel) {
      text += ` ${primaryVipPackage?.vipLevel}`;
    }
    return text;
  }, [primaryVipPackage?.vipCode, primaryVipPackage?.vipLevel]);
  const level = user?.level ? `Lv.${user?.level}` : "Lv.0";

  useEffect(() => {
    let cancel = false;
    RendererIdle.normal(() => {
      getCityNameByCode(user?.profile?.city).then((name) => !cancel && setCity(name ?? "未设置"));
      !cancel && setHeartNumber(Object.keys(user?.likedTrackIDs.ids ?? {}).length);
    });
    return () => {
      cancel = true;
    };
  }, [user?.likedTrackIDs.ids, user?.profile?.city]);

  return (
    <Card>
      <div className="flex items-center gap-3">
        {avatar ? (
          <NeteaseImage
            className="
              size-16 rounded-md border border-ink/30
              cursor-pointer hover:opacity-50
              ease-in-out duration-300 transition-opacity
            "
            image={avatar}
            shadow="float"
            cacheLazy={false}
            cache
            preview
          />
        ) : (
          <div
            className={`
              flex size-16 items-center justify-center rounded-md
              border border-ink/30
              shadow-[0_0_0_1px_rgba(0,0,0,0.04),0_4px_12px_rgba(0,0,0,0.18)]
            `}
            children={<UserRound className="size-8" />}
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <h1 className="truncate text-xl font-bold tracking-normal">
              <span>{profileName}</span>
              <span className="ml-1 text-sm text-ink/80">{level}</span>
            </h1>
            <span
              className={cx(
                `text-[10px] font-semibold  rounded-sm px-1.5 border border-ink/30`,
                user?.isTrackVip() ? "bg-primary text-primary-text" : "invisible"
              )}>
              {vipLabel}
            </span>
          </div>
          <p className="mt-1 line-clamp-2 text-[12px] leading-5 opacity-50">{profileSignature}</p>
        </div>
      </div>
      <div className="mt-5 grid grid-cols-[repeat(auto-fill,minmax(70px,1fr))] gap-2">
        <MiniStat label="城市" value={city} />
        <MiniStat label="粉丝" value={fans} />
        <MiniStat label="村龄" value={joinTime} />
        <MiniStat label="关注" value={user?.profile.follows} />
        <MiniStat label="歌单" value={user?.profile.playlistCount} />
        <MiniStat label="红心" value={heartNumber} />
      </div>
      <button
        className={cx(
          `
          mt-4 flex h-9 w-full items-center justify-center gap-2 rounded-md
          border border-ink/30 text-[12px] font-bold
          transition-all duration-300 hover:border-primary/40
          hover:bg-primary hover:text-primary-text
          active:scale-[0.98] cursor-pointer
          `
        )}
        type="button"
        title={user?.isLoggedIn ? "退出登录" : "登录"}
        onClick={user?.isLoggedIn ? logout : login}>
        {user?.isLoggedIn ? (
          <>
            <LogOut className="size-3.5" />
            <span>退出当前账号</span>
          </>
        ) : (
          <>
            <LogIn className="size-3.5" />
            <span>登录</span>
          </>
        )}
      </button>
    </Card>
  );
};

export default memo(UserDetail);
