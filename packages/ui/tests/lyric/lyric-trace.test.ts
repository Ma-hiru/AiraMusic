import { extendLyric } from "@mahiru/ui/common/components/display/lyric/utils";
import { resolveTraceScene } from "@mahiru/ui/common/components/display/lyric-trace/timing";

function line(word: string, startTime: number, endTime: number): LyricLine {
  return {
    startTime,
    endTime,
    words: [{ word, startTime, endTime }],
    translatedLyric: "",
    romanLyric: ""
  };
}

describe("resolveTraceScene", () => {
  it("同时读取全部激活行，并保留各自独立的时间范围", () => {
    const lines = extendLyric([
      line("主唱", 1000, 9000),
      ...Array.from({ length: 5 }, (_, index) =>
        line(`声部 ${index + 1}`, 1200 + index * 50, 8000 + index * 100)
      )
    ]);

    expect(resolveTraceScene(lines, 5000)).toEqual({
      count: 6,
      startTime: 1000,
      endTime: 9000
    });
    expect(resolveTraceScene(lines, 8500)).toEqual({
      count: 1,
      startTime: 1000,
      endTime: 9000
    });
    expect(resolveTraceScene(lines, 9500)).toBeUndefined();
  });

  it("空拍和纯制作信息不会生成声迹", () => {
    const lines = extendLyric([line("", 0, 5000), line("下一句", 6000, 7000)]);
    expect(resolveTraceScene(lines, 2000)).toBeUndefined();
    expect(resolveTraceScene(lines, 6500)?.count).toBe(1);
  });
});
