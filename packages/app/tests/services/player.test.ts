import PlayerService from "../../src/services/player";

function fixture(script: string) {
  return {
    execPath: process.execPath,
    execArgs: ["-e", script, "--"],
    key: "player-service-test",
    port: 0,
    onPanicError: vi.fn(),
    logger: vi.fn()
  };
}

const ready = 'console.log(JSON.stringify({type:"ready",protocolVersion:1,port:32123}));';

describe("PlayerService", () => {
  it("就绪后才提供连接，主动退出立即撤销访问并共用一次停止", async () => {
    const options = fixture(ready + "process.stdin.resume()");
    const service = new PlayerService(options);
    try {
      expect(service.name).toBe("player");
      expect(() => service.getConnection()).toThrow("未运行");
      await service.ready();
      expect(service.getConnection()).toEqual({
        endpoint: "ws://127.0.0.1:32123/ws?role=observer",
        protocols: ["aira-player-v1", "key.player-service-test"]
      });
      expect(service.getConnection("controller").endpoint).toContain("role=controller");
      const stopping = service.stop();
      expect(service.stop()).toBe(stopping);
      expect(service.running).toBe(false);
      await stopping;
      expect(options.onPanicError).not.toHaveBeenCalled();
    } finally {
      await service.stop();
    }
  });

  it("启动期间可直接停止，不必等待握手超时", async () => {
    const options = fixture("process.stdin.resume()");
    const service = new PlayerService(options);
    await Promise.all([expect(service.ready()).rejects.toThrow("就绪前退出"), service.stop()]);
    expect(options.onPanicError).not.toHaveBeenCalled();
  });

  it("启动失败交给 ready 处理，运行中意外退出只上报一次", async () => {
    const failure = fixture("process.exit(7)");
    const failed = new PlayerService(failure);
    await expect(failed.ready()).rejects.toThrow("就绪前退出");
    await failed.stop();
    expect(failure.onPanicError).not.toHaveBeenCalled();

    const crash = fixture(ready + "process.exitCode=9");
    const service = new PlayerService(crash);
    await service.ready();
    await vi.waitFor(() =>
      expect(crash.onPanicError).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ message: "Player 服务意外退出 (9)" })
      )
    );
    expect(service.running).toBe(false);
    await service.stop();
  });
});
