import { act, render, waitFor } from "@testing-library/react";
import User from "@mahiru/ui/wins/main/pages/layout/user";
import Auth, { Status } from "@mahiru/ui/common/netease/services/auth";

const mocks = vi.hoisted(() => ({
  signedIn: false,
  send: vi.fn(),
  deliver: vi.fn(),
  listen: vi.fn(),
  updateUser: vi.fn(),
  source: { cookies: vi.fn(), refresh: vi.fn(), logout: vi.fn() },
  player: { audio: { pause: vi.fn() }, playlist: { clear: vi.fn() }, history: { clear: vi.fn() } }
}));
vi.mock("@mahiru/ipc/renderer", () => ({
  RendererIPC: {
    NormalChannel: { send: mocks.send },
    MessageChannel: { listen: mocks.listen, send: mocks.deliver }
  }
}));
vi.mock("@/common/netease/services", () => ({
  get NeteaseServicesAuth() {
    return Auth;
  },
  NeteaseServicesUser: mocks.source
}));
vi.mock("@/common/netease/models", () => ({
  NeteaseUser: {
    get isLoggedIn() {
      return mocks.signedIn;
    }
  }
}));
vi.mock("@/common/netease/api", () => ({
  NeteaseAPIAuth: { status: async () => ({ code: 301 }) }
}));
vi.mock("@/common/store/user", () => ({
  useUser: () => ({ isLoggedIn: mocks.signedIn }),
  userStoreSnapshot: () => ({ _user: { userId: 1 }, updateUser: mocks.updateUser })
}));
vi.mock("@/common/lib/net", () => ({
  RendererNet: {
    autoRetryRequest: (run: () => void) => {
      run();
      return vi.fn();
    }
  }
}));
vi.mock("@/common/lib/window", () => ({
  RendererWindow: { all: { listenMessageAll: () => vi.fn() } }
}));
vi.mock("@/common/components/display/toast", () => ({ default: { show: vi.fn() } }));
vi.mock("@/wins/main/lib/handle", () => ({ default: { player: mocks.player } }));

beforeEach(() => {
  vi.clearAllMocks();
  Auth.hasSetup = false;
  mocks.signedIn = false;
  mocks.listen.mockReturnValue(vi.fn());
  mocks.source.logout.mockResolvedValue(undefined);
  vi.spyOn(Auth, "createLoginWindow").mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

it("本地存在用户和 cookie 时仍等待刷新，退出登录立即停用自动弹窗", async () => {
  const pending = Promise.withResolvers<{ userId: number }>();
  mocks.signedIn = true;
  mocks.source.refresh.mockReturnValueOnce(pending.promise);
  const view = render(<User />);
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith("event_native_auto_popups", false);
  await act(async () => pending.resolve({ userId: 1 }));
  expect(mocks.send).toHaveBeenLastCalledWith("event_native_auto_popups", true);
  const logout = Auth.logout;
  await logout();
  expect(mocks.send).toHaveBeenLastCalledWith("event_native_auto_popups", false);
  expect(mocks.deliver).toHaveBeenCalledWith("message_deliver_logout", "all", true);
  view.unmount();
  expect(Auth.on_login).toBeNull();
});

it("首次登录成功才放行，从设置窗口退出后重新静默", async () => {
  render(<User />);
  await waitFor(() => expect(Auth.createLoginWindow).toHaveBeenCalled());
  mocks.source.cookies.mockResolvedValueOnce(null);
  expect(await Auth.login("invalid")).toBe(Status.Expired);
  expect(mocks.send).toHaveBeenCalledExactlyOnceWith("event_native_auto_popups", false);
  mocks.signedIn = true;
  mocks.source.cookies.mockResolvedValueOnce({ userId: 1 });
  expect(await Auth.login("valid")).toBe(Status.Ok);
  expect(mocks.send).toHaveBeenLastCalledWith("event_native_auto_popups", true);
  mocks.signedIn = false;
  mocks.listen.mock.calls[0]![2](true);
  expect(mocks.send).toHaveBeenLastCalledWith("event_native_auto_popups", false);
  expect(Auth.hasSetup).toBe(false);
});
