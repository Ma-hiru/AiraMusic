import { act, render, cleanup, fireEvent } from "@testing-library/react";
import UpdateNotice from "@mahiru/ui/wins/main/pages/layout/update-notice";

const { send, ready, listen, deliver } = vi.hoisted(() => ({
  send: vi.fn(),
  listen: vi.fn(),
  ready: vi.fn(),
  deliver: vi.fn()
}));

vi.mock("@mahiru/ipc/renderer", () => ({
  RendererIPC: { NormalChannel: { send }, MessageChannel: { listen } }
}));
vi.mock("@/common/lib/window", () => ({
  RendererWindow: { display: { reactReadyAwait: ready } }
}));
vi.mock("@/common/lib/bus", () => ({ RendererIPCMessageBus: { display: { deliver } } }));
vi.mock("@/common/components/display/toast", () => ({ default: { show: vi.fn() } }));

const available = { status: "available", action: "release", version: "1.10.0" };

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  listen.mockReturnValue(vi.fn());
});

afterEach(cleanup);

it("announces a release in main and navigates only after display is ready", async () => {
  send.mockResolvedValueOnce({ status: "checking" });
  const { promise, resolve } = Promise.withResolvers<void>();
  ready.mockReturnValueOnce(promise);
  const view = render(<UpdateNotice />);
  const receive = listen.mock.calls[0]![2];
  act(() => receive({ ...available, revision: 1 }));

  expect(view.getByText("有新版")).toBeInTheDocument();
  fireEvent.click(view.getByRole("button", { name: "更新" }));
  expect(ready).toHaveBeenCalledOnce();
  expect(deliver).not.toHaveBeenCalled();
  await act(async () => resolve());
  expect(deliver).toHaveBeenCalledExactlyOnceWith({ type: "update" });
  expect(view.queryByText("有新版")).not.toBeInTheDocument();
});

it("ignores only that version across app launches", async () => {
  send.mockResolvedValue(available);
  const first = render(<UpdateNotice />);
  fireEvent.click(await first.findByRole("button", { name: "忽略此版本" }));
  expect(first.queryByText("有新版")).not.toBeInTheDocument();
  first.unmount();

  const reopened = render(<UpdateNotice />);
  await act(async () => {});
  expect(reopened.queryByText("有新版")).not.toBeInTheDocument();
  const receive = listen.mock.calls[1]![2];
  act(() => receive({ ...available, version: "1.10.1", revision: 1 }));
  expect(reopened.getByText("AiraMusic v1.10.1 已发布。")).toBeInTheDocument();
});
