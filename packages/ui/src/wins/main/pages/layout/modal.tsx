import { cx } from "@emotion/css";
import { useAtomValue } from "jotai";
import { memo, useRef, type FC, useLayoutEffect } from "react";
import { playModalAtom } from "@/wins/main/atoms/layout";
import AppErrorBoundary from "@/common/components/fallback/app-error-boundary";

import PlayerPage from "../player";

const Modal: FC<{ className?: string }> = ({ className }) => {
  const playModal = useAtomValue(playModalAtom);
  const panel = useRef<HTMLDivElement>(null);
  const opener = useRef<HTMLElement>(null);

  useLayoutEffect(() => {
    if (!playModal) {
      // 等主界面移除 inert 之后再恢复焦点。
      if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
      opener.current = null;
      return;
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement && active !== panel.current) opener.current = active;
    panel.current?.focus({ preventScroll: true });
  }, [playModal]);

  return (
    <div
      ref={panel}
      className={cx(
        `
          fixed inset-0 overflow-hidden bg-surface
          duration-400 ease-in-out transform transition-transform contain-content outline-none
        `,
        playModal ? "translate-y-0" : "translate-y-full",
        className
      )}
      tabIndex={-1}
      inert={!playModal}>
      <AppErrorBoundary className="h-full w-full" name="PlayerModal" canReset showError>
        <PlayerPage />
      </AppErrorBoundary>
    </div>
  );
};

export default memo(Modal);
