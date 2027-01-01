import { act, render, cleanup, waitFor, fireEvent } from "@testing-library/react";
import LinuxNativeNotice from "@mahiru/ui/wins/main/pages/layout/linux-native-notice";

const mock = vi.hoisted(() => ({
  send: vi.fn(),
  listen: vi.fn(),
  enabled: true,
  fallback: false,
  available: true,
  binding: { key: "K", modifiers: ["ctrl"] }
}));
vi.mock("@mahiru/ipc/renderer", () => ({
  RendererIPC: { NormalChannel: { send: mock.send }, MessageChannel: { listen: mock.listen } }
}));
vi.mock("@/common/store/settings", () => ({
  useSettings: () => ({
    preference: { nativeSpotlight: mock.enabled },
    shortcuts: { spotlight: mock.binding }
  })
}));
vi.mock("@/common/components/display/toast", () => ({ default: { show: vi.fn() } }));
beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  mock.enabled = true;
  mock.available = true;
  mock.fallback = false;
  mock.listen.mockReturnValue(vi.fn());
  mock.send.mockImplementation(async (type, request) => {
    if (type === "invoke_ui_native_available") return mock.available;
    if (type === "invoke_ui_native_software") return mock.fallback;
    return request === "suggest" ? "available" : "saved";
  });
});
afterEach(cleanup);

it("降级成功优先展示，不再提示独立保存，快捷键只在点击后申请写入", async () => {
  mock.fallback = true;
  const view = render(<LinuxNativeNotice />);
  expect(await view.findByText("已切换到软件渲染")).toBeInTheDocument();
  fireEvent.click(view.getByText("不再提示"));
  expect(await view.findByText("设置 Spotlight 全局快捷键")).toBeInTheDocument();
  expect(mock.send).not.toHaveBeenCalledWith("invoke_gnome_spotlight", mock.binding);
  fireEvent.click(view.getByText("写入快捷键"));
  await waitFor(() => expect(view.container).toBeEmptyDOMElement());
  expect(mock.send).toHaveBeenCalledWith("invoke_gnome_spotlight", mock.binding);
  view.unmount();
  const next = render(<LinuxNativeNotice />);
  expect(await next.findByText("设置 Spotlight 全局快捷键")).toBeInTheDocument();
  expect(next.queryByText("已切换到软件渲染")).not.toBeInTheDocument();
});

it("关闭 Spotlight 不建议写入，应用启动后发生的自动降级仍提示", async () => {
  mock.enabled = false;
  const view = render(<LinuxNativeNotice />);
  await act(async () => {});
  expect(view.container).toBeEmptyDOMElement();
  expect(mock.send).not.toHaveBeenCalledWith("invoke_gnome_spotlight", "suggest");
  mock.fallback = true;
  await act(async () => mock.listen.mock.calls[0]![2](true));
  expect(view.getByText("已切换到软件渲染")).toBeInTheDocument();
  fireEvent.click(view.getByText("知道了"));
  await waitFor(() => expect(view.container).toBeEmptyDOMElement());
  expect(localStorage.length).toBe(0);
});
