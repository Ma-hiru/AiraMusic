import { Route, Routes, MemoryRouter } from "react-router-dom";
import { act, render, cleanup, fireEvent } from "@testing-library/react";
import Version from "@mahiru/ui/common/components/page/settings/aside/version";

const { send, showToast } = vi.hoisted(() => ({
  send: vi.fn(),
  showToast: vi.fn()
}));
vi.mock("@mahiru/ipc/renderer", () => ({ RendererIPC: { NormalChannel: { send } } }));
vi.mock("@/common/components/display/toast", () => ({ default: { show: showToast } }));

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(cleanup);

it("opens the version page from settings without checking or downloading an update", () => {
  const view = render(
    <MemoryRouter initialEntries={["/settings"]}>
      <Routes>
        <Route path="/settings" element={<Version showVersionPage />} />
        <Route path="/update" element={<h1>更新日志</h1>} />
      </Routes>
    </MemoryRouter>
  );
  fireEvent.click(view.getByRole("link", { name: "版本页" }));
  expect(view.getByRole("heading", { name: "更新日志" })).toBeInTheDocument();
  expect(send).not.toHaveBeenCalled();
});

function openMenu() {
  const view = render(<Version showExportLogs />);
  const button = view.getByRole("button", { name: "导出日志" });
  fireEvent.click(button);
  const items = view.getAllByRole("menuitem");
  expect(items.map((item) => item.textContent)).toEqual(["最近 10 份日志", "全部日志"]);
  return { button, items, view };
}

it.each([
  [0, "recent"],
  [1, "all"]
])(
  "exports the selected scope and prevents duplicate requests while pending (%s)",
  async (index, scope) => {
    let finish!: (result: { ok: boolean }) => void;
    send.mockImplementation(() => new Promise((resolve) => (finish = resolve)));
    const { view, items, button } = openMenu();
    const item = items[index as number]!;
    act(() => {
      fireEvent.click(item);
      fireEvent.click(item);
    });
    expect(view.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.click(button);
    expect(view.queryByRole("menu")).not.toBeInTheDocument();
    expect(send).toHaveBeenCalledExactlyOnceWith("invoke_log_export", scope);
    expect(button).toBeDisabled();
    expect(button).toHaveTextContent("导出中");

    await act(async () => finish({ ok: true }));
    expect(button).toBeEnabled();
    expect(showToast).toHaveBeenCalledWith({ type: "success", text: "日志已导出" });
  }
);

it("silently restores the button after canceling the save dialog", async () => {
  send.mockResolvedValue({ ok: false, canceled: true });
  const { items, button } = openMenu();
  await act(async () => {
    fireEvent.click(items[0]!);
  });

  expect(button).toBeEnabled();
  expect(showToast).not.toHaveBeenCalled();
});

it("shows the main-process error and restores the button", async () => {
  send.mockResolvedValue({ ok: false, error: "暂无日志可导出" });
  const { items, button } = openMenu();
  await act(async () => {
    fireEvent.click(items[0]!);
  });

  expect(button).toBeEnabled();
  expect(showToast).toHaveBeenCalledWith({ type: "error", text: "暂无日志可导出" });
});
