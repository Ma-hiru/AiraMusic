import { act, render, cleanup, waitFor, fireEvent } from "@testing-library/react";
import UpdateDisplay from "@mahiru/ui/wins/display/pages/update";
import type { AppUpdateState } from "@mahiru/ipc/types";

const { send, listen, showToast } = vi.hoisted(() => ({
  send: vi.fn(),
  listen: vi.fn(),
  showToast: vi.fn()
}));
vi.mock("@mahiru/ipc/renderer", () => ({
  RendererIPC: { NormalChannel: { send }, MessageChannel: { listen } }
}));
vi.mock("@/common/components/display/toast", () => ({ default: { show: showToast } }));
vi.mock("@/wins/display/hooks/use-display-title", () => ({
  useDisplayTitleRegister: vi.fn()
}));

const version = "1.10.0";

beforeEach(() => {
  vi.resetAllMocks();
  listen.mockReturnValue(vi.fn());
});

afterEach(cleanup);

it.each([
  [{ status: "current", version }, "已是最新版"],
  [{ status: "available", action: "release", version }, "打开发布页"]
] as const)("opens the release page from %s", async (state, label) => {
  send.mockResolvedValueOnce(state);
  const view = render(<UpdateDisplay />);

  fireEvent.click(await view.findByRole("button", { name: label }));
  expect(send).toHaveBeenLastCalledWith("event_window_browser", {
    url: "https://github.com/Ma-hiru/AiraMusic/releases"
  });
});

it.each([
  ["download", "install"],
  ["open-installer", "open-installer"]
])(
  "downloads %s but waits for the user to start the installation",
  async (availableAction, downloadedAction) => {
    send
      .mockResolvedValueOnce({ status: "available", action: availableAction, version })
      .mockResolvedValueOnce({ status: "downloaded", action: downloadedAction, version })
      .mockResolvedValueOnce({ status: "installing", version });
    const view = render(<UpdateDisplay />);

    fireEvent.click(await view.findByRole("button", { name: "下载更新" }));
    await waitFor(() => expect(send).toHaveBeenCalledWith("invoke_app_update", "download"));

    // 下载完成后必须停在可点击状态，不能自动退出安装
    expect(send).not.toHaveBeenCalledWith("invoke_app_update", "install");
    expect(await view.findByRole("button", { name: "点击安装" })).toBeEnabled();

    fireEvent.click(view.getByRole("button", { name: "点击安装" }));
    await waitFor(() => expect(send).toHaveBeenLastCalledWith("invoke_app_update", "install"));
  }
);

it("lets users retry a failed check and toasts the failure returned from their retry", async () => {
  const { promise, resolve } = Promise.withResolvers<AppUpdateState>();
  send
    .mockResolvedValueOnce({ status: "error", error: "初次检查失败" })
    .mockReturnValueOnce(promise);
  const view = render(<UpdateDisplay />);
  const button = await view.findByRole("button", { name: "检查更新" });
  expect(showToast).not.toHaveBeenCalled();

  fireEvent.click(button);
  expect(send).toHaveBeenLastCalledWith("invoke_app_update", "check");
  const receive = listen.mock.calls[0]![2];
  act(() => receive({ status: "checking" }));
  expect(view.getByRole("button", { name: "正在检查…" })).toBeDisabled();

  const error = { status: "error", error: "GitHub Releases HTTP 403" } as const;
  await act(async () => {
    receive(error);
    resolve(error);
  });
  expect(view.getByRole("button", { name: "检查更新" })).toBeEnabled();
  expect(showToast).toHaveBeenCalledExactlyOnceWith({
    type: "error",
    text: "检查更新失败：GitHub Releases HTTP 403"
  });
});

it("can recheck a release-only update and offer the download when it becomes available", async () => {
  const release = { status: "available", action: "release", version } as const;
  send
    .mockResolvedValueOnce(release)
    .mockResolvedValueOnce({ ...release, error: "网络异常" })
    .mockResolvedValueOnce({ ...release, action: "download" });
  const view = render(<UpdateDisplay />);

  fireEvent.click(await view.findByRole("button", { name: "重新检查" }));
  await waitFor(() =>
    expect(showToast).toHaveBeenCalledExactlyOnceWith({
      type: "error",
      text: "检查更新失败：网络异常"
    })
  );
  expect(view.getByRole("button", { name: "打开发布页" })).toBeEnabled();

  fireEvent.click(view.getByRole("button", { name: "重新检查" }));
  expect(await view.findByRole("button", { name: "下载更新" })).toBeEnabled();
  expect(view.queryByRole("button", { name: "重新检查" })).not.toBeInTheDocument();
  expect(send.mock.calls.map(([, action]) => action)).toEqual(["get", "check", "check"]);
});

it("keeps newer broadcasts when an older update snapshot arrives later", async () => {
  const { promise, resolve } = Promise.withResolvers<AppUpdateState>();
  send.mockReturnValueOnce(promise);
  const view = render(<UpdateDisplay />);
  const receive = listen.mock.calls[0]![2];
  act(() => receive({ status: "downloading", version, percent: 25, revision: 3 }));
  await act(async () => resolve({ status: "idle", revision: 2 }));

  expect(view.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "25");
  expect(view.getByRole("button", { name: "下载中 25%" })).toBeDisabled();
});

it("renders release notes and opens the specific release from the update page", async () => {
  const releaseUrl = `https://github.com/Ma-hiru/AiraMusic/releases/tag/v${version}`;
  const screenshot = "https://cdn.example.test/playlist.png";
  send.mockResolvedValueOnce({
    version,
    releaseUrl,
    releaseNotes: `### 播放列表\n\n- 改善打开速度\n- ![播放列表截图](${screenshot})`,
    status: "available",
    action: "release"
  });
  const view = render(<UpdateDisplay />);
  expect(await view.findByRole("heading", { name: "播放列表" })).toBeInTheDocument();
  expect(view.getByText("改善打开速度")).toBeInTheDocument();
  expect(view.getByRole("img", { name: "播放列表截图" })).toHaveAttribute("src", screenshot);
  fireEvent.click(view.getByRole("button", { name: "打开发布页" }));
  expect(send).toHaveBeenLastCalledWith("event_window_browser", { url: releaseUrl });
});

it("omits release images without an absolute HTTPS URL", async () => {
  send.mockResolvedValueOnce({
    status: "current",
    version,
    releaseNotes:
      "版本说明\n\n![外链](http://cdn.example.test/image.png)\n\n![相对路径](/image.png)"
  });
  const view = render(<UpdateDisplay />);
  expect(await view.findByText("版本说明")).toBeInTheDocument();
  expect(view.queryByRole("img", { name: "外链" })).not.toBeInTheDocument();
  expect(view.queryByRole("img", { name: "相对路径" })).not.toBeInTheDocument();
});

it("displays the installed version's notes when no update is available", async () => {
  const releaseUrl = `https://github.com/Ma-hiru/AiraMusic/releases/tag/v${version}`;
  send.mockResolvedValueOnce({
    status: "current",
    version,
    releaseUrl,
    releaseNotes: "- 当前版本说明"
  });
  const view = render(<UpdateDisplay />);

  expect(await view.findByRole("heading", { name: `v${version}` })).toBeInTheDocument();
  expect(view.getByText("当前版本说明")).toBeInTheDocument();
  fireEvent.click(view.getByRole("button", { name: "已是最新版" }));
  expect(send).toHaveBeenLastCalledWith("event_window_browser", { url: releaseUrl });
});
