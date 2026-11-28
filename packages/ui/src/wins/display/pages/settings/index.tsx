import { memo, type FC, useCallback } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { useUser } from "@/common/store/user";
import { RendererWindow } from "@/common/lib/window";
import { RoutePath, RoutePathDisplay } from "@/common/routes";
import { NeteaseServicesAuth } from "@/common/netease/services";
import { usePlayerOutput } from "@/common/hooks/use-player-output";
import { useRouterActive } from "@/common/hooks/use-router-active";
import { useSettings, settingsStoreSnapshot } from "@/common/store/settings";
import { useDisplayTitleRegister } from "@/wins/display/hooks/use-display-title";
import Settings, { type SettingsTab } from "@/common/components/page/settings";

interface DisplaySettingsContentProps {
  tab?: SettingsTab;
  className?: string;
  inDrawer?: boolean;
  routerActive: boolean;
  onTabChange?: NormalFunc<[tab: SettingsTab]>;
}

const SettingsDisplay: FC<object> = () => {
  useDisplayTitleRegister("settings", "设置");
  const routerActive = useRouterActive(RoutePathDisplay, "settings");
  const navigate = useNavigate();
  const location = useLocation();
  const { tab } = RoutePath.parseQuery<{ tab?: string }>(location, RoutePathDisplay.settings);
  const changeTab = useCallback(
    (next: SettingsTab) =>
      navigate(
        next === "agent"
          ? RoutePath.withQuery(RoutePathDisplay.settings, { tab: next })
          : RoutePathDisplay.settings,
        { replace: true }
      ),
    [navigate]
  );

  return (
    <DisplaySettingsContent
      className="display-container"
      routerActive={routerActive}
      tab={tab === "agent" ? "agent" : "general"}
      onTabChange={changeTab}
    />
  );
};

export const DisplaySettingsContent: FC<DisplaySettingsContentProps> = ({
  className,
  onTabChange,
  tab,
  inDrawer,
  routerActive
}) => {
  const { output, updateOutput } = usePlayerOutput(routerActive);

  const login = useCallback(() => {
    RendererWindow.main.send("message_dispatch_need_login", true);
  }, []);

  return (
    <Settings
      className={className}
      tab={tab}
      login={login}
      output={output}
      user={useUser()}
      inDrawer={inDrawer}
      settings={useSettings()}
      routerActive={routerActive}
      updateOutput={updateOutput}
      logout={NeteaseServicesAuth.logout}
      updateSettings={settingsStoreSnapshot().updateSettings}
      onTabChange={onTabChange}
    />
  );
};

export default memo(SettingsDisplay);
