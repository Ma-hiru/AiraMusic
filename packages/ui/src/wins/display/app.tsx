import { type FC } from "react";
import { RouterProvider } from "react-router-dom";
import { DisplayRouter } from "@/wins/display/router";
import { useShortcutForwarder } from "@/common/hooks/use-shortcut-forwarder";
import { useMemorySaveModeBridge } from "@/common/hooks/use-memory-save-mode-bridge";

const App: FC = () => {
  // 信息窗聚焦时，命中的快捷键转发给主窗口执行
  useShortcutForwarder();
  // 设置里的省内存模式：主窗口可能在设置期间已被释放
  useMemorySaveModeBridge();
  return <RouterProvider router={DisplayRouter} />;
};

export default App;
