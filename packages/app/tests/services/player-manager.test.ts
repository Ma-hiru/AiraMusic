import { MainServices } from "../../src/services";
import { MainRuntime } from "../../src/lib/runtime";
import { MainPortResolver } from "../../src/lib/port";

vi.mock("electron", () => ({ safeStorage: {} }));
vi.mock("@/lib/log", () => ({
  Log: { debug: vi.fn(), error: vi.fn(), format: String },
  runWithLogContext: <T>(_context: unknown, action: () => T) => action()
}));
vi.mock("@/lib/key-value-store", () => ({}));
vi.mock("@/inner/agent/mcp", () => ({}));
vi.mock("@/services/ncm", () => ({ default: class {} }));
vi.mock("@/services/proxy", () => ({ default: class {} }));
vi.mock("@/services/store", () => ({ default: class {} }));
vi.mock("@/lib/path-resolver", () => ({
  // 让 Player.run 使用工作区构建产物，其他主进程服务不启动。
  MainPathResolver: { appUserDataJoin: () => "", playerBinaryPath: undefined }
}));

it("候选端口耗尽时使用子进程实际端口，重启只复用本轮应用对应角色的密钥", async () => {
  using resolve = vi.spyOn(MainPortResolver, "resolve").mockImplementation(async (name) => {
    if (name === "player") throw new Error("no available port");
    return 1;
  });
  const onPanic = vi.fn();
  const services = new MainServices({ services: [], onPanic });
  try {
    const starting = services.startService("player");
    expect(services.startService("player")).toBe(starting);
    await starting;
    expect(resolve).toHaveBeenCalledWith("player", expect.anything());
    const first = services.player!.getConnection();
    expect(Number(new URL(first.endpoint).port)).toBeGreaterThan(0);
    await services.stopService("player");
    expect(services.getInstance("player")).toBeNull();
    await services.startService("player");
    expect(services.player!.getConnection().protocols[1]).toBe(first.protocols[1]);
    expect(services.player!.getCredentials("observer").key).toBe(MainRuntime.playerObserverKey);
    expect(services.player!.getCredentials("controller").key).toBe(MainRuntime.playerAccessKey);
    expect(MainRuntime.playerAccessKey).not.toBe(MainRuntime.playerObserverKey);
  } finally {
    await services.stopAll();
  }
  expect(services.player).toBeNull();
  expect(onPanic).not.toHaveBeenCalled();
}, 35_000);
