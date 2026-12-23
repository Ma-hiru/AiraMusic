import { UINative, type Track } from "@mahiru/ui-native";

import UINativeService from "../../src/services/ui-native";

const track: Track = {
  id: 9223372036854775807n,
  title: "歌曲\n第二行",
  translate_title: "",
  alias_title: "",
  duration_ms: 135600,
  artists: [{ id: 42n, name: "歌手", translate_name: "", alias_name: "", avatar_url: "" }],
  album: { id: 123n, name: "专辑", pic_url: "" }
};

const fixture = (script: string) => ({
  execPath: process.execPath,
  execArgs: ["-e", script],
  dataDir: import.meta.dirname,
  onNotify: vi.fn(),
  logger: vi.fn(),
  onPanicError: vi.fn()
});

describe("ui-native stdio 服务", () => {
  it("按行解析拆包和合包，隔离日志与坏消息，双向传输 i64 不丢精度", async () => {
    const options = fixture(String.raw`
      const lines = require("node:readline").createInterface({ input: process.stdin });
      process.stdout.write('{"Det');
      lines.once("line", (line) => {
        const id = line.match(/"id":(-?\d+)/)[1];
        process.stderr.write('{"Detail":{"Cover":5}}\n');
        process.stdout.write('ail":{"Cover":' + id + '}}\ninvalid\n{"Detail":{"Album":"1"}}\n');
        process.stdout.write('{"Detail":{"Artist":42}}\n{"Detail":{"Album":123}}\n');
      });
    `);
    const service = new UINativeService(options);
    try {
      await service.ready();
      await service.send({ Global: { Track: track } });
      await vi.waitFor(() => expect(options.onNotify).toHaveBeenCalledTimes(3));
      expect(options.onNotify.mock.calls).toEqual([
        [{ Detail: { Cover: track.id } }],
        [{ Detail: { Artist: 42n } }],
        [{ Detail: { Album: 123n } }]
      ]);
      expect(options.logger).toHaveBeenCalledWith("debug", '{"Detail":{"Cover":5}}');
      expect(options.logger).toHaveBeenCalledWith("error", expect.any(String));
    } finally {
      const stopping = service.stop();
      expect(service.stop()).toBe(stopping);
      await stopping;
    }
    expect(options.onPanicError).not.toHaveBeenCalled();
    await expect(service.send({ Global: { Track: track } })).rejects.toThrow("未运行");
  });

  it("播放动作保留小数进度并拒绝越界、非安全 ID", async () => {
    const options = fixture(String.raw`
      process.stdout.write('{"Player":{"Seek":{"track_id":42,"percent":12.375}}}\n{"Player":{"Heart":9007199254740993}}\n{"Player":{"Seek":{"track_id":42,"percent":110}}}\n{"Player":"Next"}\n');
      process.stdin.resume();
    `);
    const service = new UINativeService(options);
    try {
      await vi.waitFor(() => expect(options.onNotify).toHaveBeenCalledTimes(2));
      expect(options.onNotify.mock.calls).toEqual([
        [{ Player: { Seek: { track_id: 42n, percent: 12.375 } } }],
        [{ Player: "Next" }]
      ]);
    } finally {
      await service.stop();
    }
  });

  it("等待当前开窗回执，忽略旧序号，保留普通数字字段", async () => {
    const options = fixture(String.raw`
      const lines = require("node:readline").createInterface({input:process.stdin});
      lines.on("line", line => {
        const id = JSON.parse(line).OpenSpotlight;
        const reply = (request_id,opened) => console.log(JSON.stringify({SpotlightOpened:{request_id,opened}}));
        reply(id+1, false);
        reply(id, id===1);
      });
    `);
    const service = new UINativeService(options);
    try {
      await service.ready();
      expect(service.available).toBe(true);
      const opening = service.openSpotlight();
      expect(service.openSpotlight()).toBe(opening);
      await expect(opening).resolves.toBe(true);
      await expect(service.openSpotlight()).resolves.toBe(false);
      expect(options.logger).not.toHaveBeenCalled();
      expect(options.onNotify).not.toHaveBeenCalled();
    } finally {
      await service.stop();
    }
    expect(service.available).toBe(false);
    await expect(service.openSpotlight()).resolves.toBe(false);
  });

  it("辅助进程存活但没有开窗回执时，超时回退后可以再次请求", async () => {
    const options = fixture(`
      const lines = require("node:readline").createInterface({ input: process.stdin });
      lines.on("line", line => {
        const id = JSON.parse(line).OpenSpotlight;
        if (id === 2) console.log(JSON.stringify({SpotlightOpened: {request_id:id,opened:true}}));
      });
    `);
    const service = new UINativeService(options);
    try {
      await service.ready();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const first = service.openSpotlight();
      vi.advanceTimersByTime(2000);
      await expect(first).resolves.toBe(false);
      vi.useRealTimers();
      await expect(service.openSpotlight()).resolves.toBe(true);
    } finally {
      vi.useRealTimers();
      await service.stop();
    }
  });

  it("进程读取开窗请求后退出，等待方立即回退", async () => {
    const options = fixture("process.stdin.once('data', () => process.exit(2))");
    const service = new UINativeService(options);
    await service.ready();
    await expect(service.openSpotlight()).resolves.toBe(false);
    expect(service.available).toBe(false);
    await vi.waitFor(() => expect(options.onPanicError).toHaveBeenCalledOnce());
  });

  it("二进制不存在时拒绝启动，避免重复上报", async () => {
    const options = { ...fixture(""), execPath: import.meta.filename + ".missing" };
    const service = new UINativeService(options);
    await expect(service.ready()).rejects.toMatchObject({ code: "ENOENT" });
    await service.stop();
    expect(options.onPanicError).not.toHaveBeenCalled();
  });

  it("就绪后意外退出只上报一次", async () => {
    const options = fixture("process.exit(3)");
    const service = new UINativeService(options);
    await Promise.all([service.ready(), service.ready()]);
    await vi.waitFor(() => expect(options.onPanicError).toHaveBeenCalledOnce());
    await service.stop();
  });

  it("原生端无需发送就绪消息，关闭管道后仍存活的进程也会被回收", async () => {
    const child = UINative.run(fixture("setInterval(() => {}, 1000)"));
    await child.ready;
    await child.stop();
    expect(child.running).toBe(false);
  });
});
