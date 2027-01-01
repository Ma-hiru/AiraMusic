import { render, cleanup, waitFor, fireEvent } from "@testing-library/react";
import { RendererShortcutConstants } from "@mahiru/ui/common/constants/shortcut";
import Shortcut from "@mahiru/ui/common/components/page/settings/content/shortcut";

const { send, toast } = vi.hoisted(() => ({ send: vi.fn(), toast: vi.fn() }));
vi.mock("@/common/lib/device", () => ({ RendererDevice: { platform: Promise.resolve("linux") } }));
vi.mock("@/common/components/display/toast", () => ({ default: { show: toast } }));
vi.mock("@mahiru/ipc/renderer", () => ({ RendererIPC: { NormalChannel: { send } } }));
beforeEach(() => vi.resetAllMocks());
afterEach(cleanup);

it("关闭 Spotlight 时不探测，启用后仅点击才请求写入当前组合", async () => {
  const data = RendererShortcutConstants.defaultBindings;
  data.spotlight = { key: "k", modifiers: ["meta"] };
  const view = render(<Shortcut data={data} patchSettings={vi.fn()} spotlightEnabled={false} />);
  expect(send).not.toHaveBeenCalled();
  send.mockResolvedValueOnce("available").mockResolvedValueOnce("cancelled");
  view.rerender(<Shortcut data={data} patchSettings={vi.fn()} spotlightEnabled />);
  const button = await view.findByRole("button", { name: "写入 GNOME 快捷键" });
  expect(send).toHaveBeenCalledExactlyOnceWith("invoke_gnome_spotlight", "check");
  fireEvent.click(button);
  await waitFor(() => expect(button).toBeEnabled());
  expect(send).toHaveBeenLastCalledWith("invoke_gnome_spotlight", data.spotlight);
  expect(toast).not.toHaveBeenCalled();
});
