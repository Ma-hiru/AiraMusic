import { useSetAtom } from "jotai";
import { memo, useEffect } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useUser } from "@/common/store/user";
import { RendererWindow } from "@/common/lib/window";
import { RendererIPCMessageBus } from "@/common/lib/bus";
import { RendererModified } from "@/common/lib/modified";
import { playModalAtom } from "@/wins/main/atoms/layout";
import { RoutePath, RoutePathMain } from "@/common/routes";
import { useLatestRef } from "@/common/hooks/use-latest-ref";
import { useListenable } from "@/common/hooks/use-listenable";
import { isDisplayResource } from "@/wins/main/hooks/use-display-action";
import { useAgentToolHandle } from "@/wins/main/hooks/use-agent-tool-handle";
import { useTrayCapsuleBridge } from "@/wins/main/hooks/use-tray-capsule-bridge";
import { useMemorySaveModeBridge } from "@/common/hooks/use-memory-save-mode-bridge";

const Bus = () => {
  const userRef = useLatestRef(useUser());
  const locationRef = useLatestRef(useLocation());
  const navigate = useNavigate();
  const setPlayModal = useSetAtom(playModalAtom);
  const displayBus = useListenable(RendererIPCMessageBus.display);
  useEffect(() => {
    const data = displayBus.data;
    if (!data.length) return;
    RendererIPCMessageBus.consume(displayBus.type);
    const action = data.findLast((item) => item.type !== "search" && item.type !== "settings");
    if (!action) return;
    let target: string;
    switch (action.type) {
      case "album":
        target = RoutePath.withQuery(RoutePathMain.album, { id: action.id });
        break;
      case "artist":
        target = RoutePath.withQuery(RoutePathMain.artist, { id: action.id });
        break;
      case "playlist":
        target = RoutePathMain.playlist.withQuery(action.id, action.source, action.scope);
        break;
      case "history":
        target = RoutePathMain.history;
        break;
      case "star":
        target = RoutePathMain.star;
        break;
      default:
        return;
    }
    const current = locationRef.current;
    if (current.pathname + current.search !== target) {
      if (isDisplayResource(current, action, userRef.current?.likedPlaylist.id)) {
        navigate(target, { replace: true });
      } else {
        navigate(target);
      }
    }
    setPlayModal(false); // 关闭播放页面

    RendererWindow.current.focus();
  }, [displayBus.data, displayBus.type, locationRef, navigate, setPlayModal, userRef]);

  // 资源修改仍同步到当前路由。
  const modifiedBus = useListenable(RendererIPCMessageBus.modified);
  // 用 ref 读取最新 user/location 不然容易依赖循环
  useEffect(() => {
    const modifies = modifiedBus.data;
    if (modifies.length === 0) return;
    RendererIPCMessageBus.consume(modifiedBus.type);

    for (const m of modifies) {
      switch (m.type) {
        case "playlist-update":
          RendererModified.mark({
            type: "playlist",
            id: m.id,
            source: m.source
          });
          break;
        case "user-playlist": {
          const user = userRef.current;
          user &&
            RendererModified.mark({
              type: "userPlaylist",
              user
            });
          break;
        }
        case "remove-playlist": {
          const { id } = RoutePathMain.playlist.parseQuery(locationRef.current, false);
          if (id !== m.id) break;
          RendererModified.mark({
            navigate,
            type: "removePlaylist",
            id: m.id,
            homePath: RoutePathMain.home
          });
          break;
        }
        case "album":
          RendererModified.mark({
            type: "album",
            id: m.id
          });
      }
    }
  }, [modifiedBus.data, modifiedBus.type, navigate, userRef, locationRef]);
  useAgentToolHandle();
  useTrayCapsuleBridge();
  useMemorySaveModeBridge();

  return null;
};

export default memo(Bus);
