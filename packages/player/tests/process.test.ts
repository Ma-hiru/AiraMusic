import { it, vi, expect } from "vitest";
import { randomUUID } from "node:crypto";

import { Player, type Message, type Request } from "../index";

function fixture(script: string, port = 0) {
  return { port, key: randomUUID(), execPath: process.execPath, execArgs: ["-e", script, "--"] };
}

it("只通过环境传递密钥，支持拆包的就绪行", async () => {
  const child = Player.run(
    fixture(`
    const key = process.env.AIRA_PLAYER_KEY
    if (!key || process.argv.includes(key) || process.argv.slice(-2).join(" ") !== "--port 0") process.exit(1)
    process.stdout.write('{"type":"ready",')
    setTimeout(() => console.log('"protocolVersion":1,"port":32500}'), 10)
    process.stdin.resume()
  `)
  );
  try {
    await child.ready;
    expect(child.getConnection().endpoint).toBe("ws://127.0.0.1:32500/ws?role=observer");
  } finally {
    await child.stop();
  }
});

it.each([
  "invalid",
  '{"type":"ready","port":42,"protocolVersion":2}',
  '{"type":"ready","port":43,"protocolVersion":1}'
])("拒绝错误握手并回收子进程 %s", async (line) => {
  const child = Player.run(fixture(`console.log('${line}');process.stdin.resume()`, 42));
  await expect(child.ready).rejects.toThrow("就绪消息无效");
  await child.closed;
  expect(child.running).toBe(false);
});

it("超时和 spawn 失败时都能结束等待", async () => {
  const slow = Player.run({ ...fixture("process.stdin.resume()"), startupTimeoutMs: 30 });
  await expect(slow.ready).rejects.toThrow(/启动超时.*尚未收到 Rust 启动记录/);
  await slow.closed;
  const missing = Player.run({ ...fixture(""), execPath: "missing-player-" + randomUUID() });
  await expect(missing.ready).rejects.toThrow();
  await missing.closed;
});

it("启动超时保留最后一个 Rust 阶段，普通 stderr 和其他模块的日志不覆盖阶段", async () => {
  const logger = vi.fn();
  const player = Player.run({
    ...fixture(`
      console.error(JSON.stringify({level:"INFO", target:"player::startup", fields:{message:"绑定回环端口",port:12345}}))
      console.error(JSON.stringify({level:"INFO", target:"player::startup", fields:{message:"调用 mpv_initialize"}}))
      console.error("native stderr")
      console.error(JSON.stringify({level:"ERROR", target:"service", fields:{message:"其他错误"}}))
      process.stdin.resume()
    `),
    logger,
    startupTimeoutMs: 500
  });
  try {
    await expect(player.ready).rejects.toThrow(
      /Player 启动超时.*pid=\d+.*最后阶段.*mpv_initialize/
    );
    expect(logger).toHaveBeenCalledWith(
      "debug",
      expect.stringContaining('绑定回环端口 {"port":12345}')
    );
    expect(logger).toHaveBeenCalledWith("error", expect.stringContaining("native stderr"));
    expect(logger).toHaveBeenCalledWith("error", expect.stringContaining("其他错误"));
  } finally {
    await player.stop();
  }
});

function read(ws: WebSocket) {
  return new Promise<Message>((resolve, reject) => {
    ws.onmessage = (event) => resolve(JSON.parse(String(event.data)));
    ws.onerror = () => reject(new Error("连接失败"));
    ws.onclose = () => reject(new Error("连接提前关闭"));
  });
}

it("真实子进程可同时连接控制端和观察端，并在持有连接时正常退出", async () => {
  const key = randomUUID();
  const observerKey = randomUUID();
  const logger = vi.fn();
  const player = Player.run({
    port: 0,
    key,
    observerKey,
    logger
  });
  try {
    await player.ready;
    const controller = player.getConnection("controller");
    const observer = player.getConnection();
    expect(controller.endpoint).not.toContain(key);
    // 在控制席空闲时尝试用只读密钥抢占，避免把 409 误认为权限校验成功。
    const denied = new WebSocket(controller.endpoint, observer.protocols);
    await expect(read(denied)).rejects.toThrow();
    const ctl = new WebSocket(controller.endpoint, controller.protocols);
    const obs = new WebSocket(observer.endpoint, observer.protocols);
    const snapshots = await Promise.all([read(ctl), read(obs)]);
    for (const snapshot of snapshots)
      expect(snapshot).toMatchObject({ type: "snapshot", state: { status: "idle" } });
    expect(ctl.protocol).toBe("aira-player-v1");
    const request: Request = {
      type: "command",
      requestId: "v",
      command: { method: "setVolume", volume: 0.25 }
    };
    obs.send(JSON.stringify(request));
    await expect(read(obs)).resolves.toMatchObject({ type: "error", requestId: "v" });
    const result = Promise.all([read(ctl), read(obs)]);
    ctl.send(JSON.stringify(request));
    await expect(result).resolves.toMatchObject([
      { type: "reply", requestId: "v" },
      { type: "change", change: { state: { volume: 0.25 } } }
    ]);
  } finally {
    await player.stop();
  }
  expect(await player.closed).toEqual({ code: 0, signal: null });
  expect(logger).toHaveBeenCalledWith("debug", expect.stringContaining("已进入 Rust"));
  expect(logger).toHaveBeenCalledWith("debug", expect.stringContaining("调用 mpv_initialize"));
  expect(logger).toHaveBeenCalledWith("debug", expect.stringContaining("写入 ready 握手"));
  const logs = JSON.stringify(logger.mock.calls);
  expect(logs).not.toContain(key);
  expect(logs).not.toContain(observerKey);
}, 25_000);
