import { createRef } from "react";
import { act, render, screen, cleanup, fireEvent } from "@testing-library/react";
import { LyricMode, type TypographicMode } from "@mahiru/ui/common/enum";
import { createLyricTimeline } from "@mahiru/ui/common/lib/lyric-timeline";
import { planRibbon } from "@mahiru/ui/common/components/display/lyric-ribbon/lanes";
import { createRibbonMetrics } from "@mahiru/ui/common/components/display/lyric-ribbon/metrics";
import {
  defaultSettings,
  NeteaseSettings
} from "@mahiru/ui/common/netease/models/netease-settings";
import {
  captionRows,
  planColumns
} from "@mahiru/ui/common/components/display/lyric-vertical/columns";
import LyricRibbon from "@mahiru/ui/common/components/display/lyric-ribbon";
import LyricVertical from "@mahiru/ui/common/components/display/lyric-vertical";
import type { LyricClockRef } from "@mahiru/ui/common/components/display/lyric-shared/use-lyric-clock";

afterEach(cleanup);

function line(start: number, text: string, duet = false): LyricLine {
  const words = Array.from(text, (word, i) => ({
    word,
    startTime: start + i * 300,
    endTime: start + (i + 1) * 300,
    romanWord: "注" + i
  }));
  return {
    startTime: start,
    endTime: words.at(-1)!.endTime,
    words,
    romanLyric: "整句音译",
    translatedLyric: "",
    isDuet: duet,
    translations: [
      { language: "en", text: "translated" },
      { language: "ja", text: "ほし" }
    ]
  };
}
const data = [
  line(0, "让街灯慢慢退远"),
  line(7300, "远处传来汽笛声"),
  line(7630, "我在这里", true),
  line(9600, "留给夜色保管")
];

function setup(layout: TypographicMode, source = data) {
  const ref = createRef<LyricClockRef>();
  const View = layout === LyricMode.Ribbon ? LyricRibbon : LyricVertical;
  const lyric: NeteaseLyricModel = {
    data: source,
    rmExisted: true,
    tlExisted: true,
    noteExisted: true
  };
  const click = vi.fn(),
    scrub = vi.fn();
  const props = {
    ref,
    lyric,
    rmActive: true,
    tlActive: true,
    tlLanguages: ["ja"],
    noteActive: true,
    onWordClick: click,
    onScrub: scrub
  };
  const result = render(<View {...props} />);
  const time = (ms: number, snap = false) =>
    act(() => {
      ref.current!.sync(ms, snap);
    });
  return { ...result, View, time, click, scrub, props };
}

it("新模式分别保存偏好，旧版和未知模式回填默认值", () => {
  const { lyric } = defaultSettings;
  const config = new NeteaseSettings({
    ...defaultSettings,
    lyric: {
      ...lyric,
      mode: LyricMode.Ribbon,
      ribbon: { ...lyric.ribbon, font: "serif" },
      vertical: { ...lyric.vertical, showProgressLine: true }
    }
  });
  const restored = NeteaseSettings.fromObject(JSON.parse(JSON.stringify(config)));
  expect(restored.lyric.mode).toBe(LyricMode.Ribbon);
  expect(restored.lyric.ribbon.font).toBe("serif");
  expect(restored.lyric.vertical.font).toBe("serif");
  expect(restored.lyric.vertical.showProgressLine).toBe(true);
  expect(restored.lyric.ribbon).not.toHaveProperty("showProgressLine");
  const old = NeteaseSettings.fromObject({
    ...defaultSettings,
    lyric: JSON.parse('{"mode":"flow","flow":{"nextAlign":"inset"}}')
  });
  expect(old.lyric.flow.nextAlign).toBe("inset");
  expect(old.lyric.vertical.font).toBe("serif");
  expect(old.lyric.vertical.showProgressLine).toBe(false);
  expect(old.lyric.mode).toBe(LyricMode.Flow);
  expect(
    NeteaseSettings.fromObject({
      ...defaultSettings,
      lyric: { ...lyric, mode: "unknown" as LyricMode }
    }).lyric.mode
  ).toBe(LyricMode.Classic);
});

it("横卷从实际宽度双向定位，相邻词和空拍边界连续，拖出视窗时限制在已测量的两端", () => {
  const m = createRibbonMetrics([
    { start: 200, end: 450, left: 0, right: 20 },
    { start: 450, end: 950, left: 24, right: 118 },
    { start: 1450, end: 2100, left: 147, right: 217 }
  ]);
  expect(m.position(450)).toBe(22);
  expect(m.timeAt(22)).toBe(450);
  expect(m.timeAt(-10)).toBe(200);
  expect(m.timeAt(300)).toBe(2100);
  for (const t of [200, 229.75, 450, 684, 950, 1200, 1500, 2100])
    expect(m.timeAt(m.position(t))).toBeCloseTo(t);
});

it.each([LyricMode.Ribbon, LyricMode.Vertical] as const)(
  "%s 复用时间轴，回跳、并唱、译文选择、注音和列表可切换",
  (layout) => {
    const { time, View, click, props, rerender, container } = setup(layout);
    time(4250);
    expect(screen.getByRole("button", { name: "间奏" })).toHaveTextContent("●●●");
    time(8100, true);
    expect(screen.getAllByText("ほし")).toHaveLength(2);
    expect(screen.queryByText("translated")).not.toBeInTheDocument();
    expect(screen.getAllByText("整句音译")).toHaveLength(2);
    const word = container.querySelector<HTMLElement>('[data-word="7930"]')!;
    expect(word.querySelector("rt")).not.toBeNull();
    expect(word.style.getPropertyValue("--sung")).toBe("56.7%");
    fireEvent.click(word);
    expect(click).toHaveBeenCalledWith(7930);
    time(1070, true);
    expect(screen.getAllByText("整句音译")).toHaveLength(1);
    rerender(<View {...props} showList />);
    expect(screen.getByLabelText("歌词列表")).toBeInTheDocument();
    expect(container.querySelector(".lyric-ribbon,.lyric-vertical")).toBeNull();
    rerender(<View {...props} rmActive={false} tlActive={false} noteActive={false} />);
    expect(container.querySelector("rt")).toBeNull();
    expect(container.querySelector(".lyric-reading")).toBeNull();
  }
);

it("竖读浏览不跳播放时间，跨行后保留浏览位置，外部跳转恢复跟随", () => {
  const { time, click, scrub, container } = setup(LyricMode.Vertical);
  const view = screen.getByLabelText("竖读歌词");
  fireEvent.keyDown(view, { key: "ArrowLeft" });
  const focus = () => container.querySelector('[data-focus="true"]')?.getAttribute("data-column");
  expect(focus()).toBe("1");
  time(9700);
  expect(focus()).toBe("1");
  expect(click).not.toHaveBeenCalled();
  expect(scrub).not.toHaveBeenCalled();
  time(400, true);
  expect(focus()).toBe("0");
  expect(screen.queryByText("回到当前句")).toBeNull();
});

it("竖读侧线默认关闭，整句歌词开启后按句长同步，回跳和关闭不替换字框", () => {
  const single = line(0, "整句");
  single.words = [{ word: "整句", startTime: 0, endTime: 600 }];
  const { time, props, rerender, container } = setup(LyricMode.Vertical, [single]);
  const view = container.querySelector(".lyric-vertical");
  const token = container.querySelector<HTMLElement>("[data-word]")!;
  expect(view).toHaveAttribute("data-progress-line", "false");
  time(300);
  rerender(<LyricVertical {...props} showProgressLine />);
  expect(view).toHaveAttribute("data-progress-line", "true");
  expect(token.style.getPropertyValue("--sung")).toBe("50%");
  time(120, true);
  expect(token.style.getPropertyValue("--sung")).toBe("20%");
  rerender(<LyricVertical {...props} />);
  expect(view).toHaveAttribute("data-progress-line", "false");
  expect(container.querySelector("[data-word]")).toBe(token);
});

it("竖读译文区只跟随语言和音译开关，进出对唱不改变预留行数", () => {
  const { time, props, rerender, container } = setup(LyricMode.Vertical);
  const box = container.querySelector<HTMLElement>(".lyric-vertical__readings")!;
  expect(box.style.getPropertyValue("--reading-count")).toBe("2");
  time(8100);
  expect(box.querySelectorAll(".lyric-reading")).toHaveLength(4);
  expect(box.style.getPropertyValue("--reading-count")).toBe("2");
  rerender(<LyricVertical {...props} rmActive={false} />);
  expect(box.style.getPropertyValue("--reading-count")).toBe("1");
});

it.each([LyricMode.Ribbon, LyricMode.Vertical] as const)(
  "%s 制作信息、三点间奏与歌词共用轨道，译文开关只影响间奏文字",
  (mode) => {
    const { time, View, click, props, rerender, container } = setup(mode, [
      line(2000, "林间"),
      line(8600, "晚风")
    ]);
    const lyric = {
      ...props.lyric,
      embeds: [
        {
          t: -20,
          position: 0,
          c: [
            {
              tx: "词曲：夜航",
              li: "https://example.com/avatar.jpg",
              or: "orpheus://nm/artist/home?id=17301"
            }
          ]
        }
      ]
    };
    const onArtistClick = vi.fn();
    const options = { ...props, lyric, onArtistClick };
    rerender(<View {...options} />);
    const track = container.querySelector(".lyric-ribbon__track, .lyric-vertical__track")!;
    const credit = screen.getByText("词曲：夜航");
    const first = screen.getByText("林");
    const wait = screen.getByRole("button", { name: "间奏" });
    expect(track).toContainElement(credit);
    expect(track).toContainElement(first);
    expect(track).toContainElement(wait);
    expect(credit.closest("[data-kind]")).toHaveAttribute("data-active", "true");
    fireEvent.click(credit);
    expect(onArtistClick).toHaveBeenCalledExactlyOnceWith(17301);
    expect(click).not.toHaveBeenCalled();
    expect(screen.queryByText("间奏")).toBeNull();
    time(2000);
    expect(first.closest("[data-kind]")).toHaveAttribute("data-active", "true");
    expect(credit).toBeInTheDocument();
    time(5600);
    expect(wait.closest("[data-kind]")).toHaveAttribute("data-active", "true");
    const dots = [...wait.querySelectorAll<HTMLElement>("[data-word]")];
    expect(dots.map((el) => el.dataset["fill"])).toEqual(["done", "moving", "pending"]);
    expect(dots[1]!.style.getPropertyValue("--sung")).toBe("50%");
    expect(screen.getByText("间奏")).toHaveClass("lyric-reading");
    rerender(<View {...options} tlActive={false} />);
    expect(screen.getByText("间奏")).toBeInTheDocument();
    rerender(<View {...options} rmActive={false} tlActive={false} />);
    expect(screen.queryByText("间奏")).toBeNull();
    expect(wait).toHaveTextContent("●●●");
    time(8600);
    expect(dots.every((el) => el.dataset["fill"] === "done")).toBe(true);
    time(2100, true);
    expect(dots.every((el) => el.dataset["fill"] === "pending")).toBe(true);
    expect(screen.getByText("林")).toBe(first);
  }
);

it("同刻署名不抢首句，显式空行与对唱尾音后的空档只生成一个间奏", () => {
  const { at, rows } = createLyricTimeline({
    data: [line(0, "长".repeat(10)), line(500, "答", true), line(1000, " "), line(9000, "尾")],
    embeds: [{ t: 0, position: 1, c: [{ tx: "制作" }] }]
  });
  expect(rows.map((row) => row.kind)).toEqual(["credit", "vocal", "vocal", "wait", "vocal"]);
  expect(at(0).active).toEqual([rows[1]]);
  expect(at(2999).active).toEqual([rows[1]]);
  expect(at(3000).anchor).toBe(rows[3]);
  expect(rows[3]!.line).toMatchObject({ startTime: 3000, endTime: 9000 });
  const plan = planRibbon(rows);
  expect(plan[0]).toBe(plan[1]);
  expect(plan[0]!.lanes).toHaveLength(2);
  expect(plan[3]).toBe(plan[4]);
  expect(plan[3]!.lanes[0]).toEqual([rows[3], rows[4]]);
});

const responses = [
  line(0, "甲乙"),
  line(590, "丙丁", true),
  line(1190, "戊己"),
  line(1800, "庚辛", true)
];
it("短应答、十毫秒交叠和无重叠的间隙使用同一组声部槽", () => {
  const { at, rows } = createLyricTimeline({ data: responses });
  const plan = planRibbon(rows);
  expect(plan.every((part) => part === plan[0])).toBe(true);
  expect(plan[0]!.lanes.map((lane) => lane.map((row) => row.order))).toEqual([
    [0, 2],
    [1, 3]
  ]);
  expect(at(589).active.map((v) => v.order)).toEqual([0]);
  expect(at(595).active.map((v) => v.order)).toEqual([0, 1]);
  expect(at(600).active.map((v) => v.order)).toEqual([1]);
  expect(at(1190).active.map((v) => v.order)).toEqual([2]);
  expect(at(1793).active).toEqual([]);
  expect(at(1793).anchor).toBe(rows[2]);
  expect(captionRows(at(595)).map((r) => r.order)).toEqual([1]);
  const ranges = planColumns(rows);
  expect(ranges[0]).toBe(ranges[1]);
  expect(ranges[1]).toBe(ranges[2]);
});

it.each([LyricMode.Ribbon, LyricMode.Vertical] as const)(
  "%s 重叠前后保留原声部的词节点及独立进度",
  (mode) => {
    const { time, container } = setup(mode, responses);
    const active = () =>
      container.querySelectorAll(
        '[data-row][data-active="true"],[data-column][data-active="true"]'
      );
    const word = (ms: number) => container.querySelector<HTMLElement>('[data-word="' + ms + '"]')!;
    time(575);
    const first = word(300),
      second = word(590);
    expect(active()).toHaveLength(1);
    time(595);
    expect(active()).toHaveLength(2);
    expect(word(300)).toBe(first);
    expect(first.style.getPropertyValue("--sung")).toBe("98.3%");
    expect(second.style.getPropertyValue("--sung")).toBe("1.7%");
    time(645);
    expect(active()).toHaveLength(1);
    expect(word(590)).toBe(second);
    expect(second.style.getPropertyValue("--sung")).toBe("18.3%");
    expect(first.style.getPropertyValue("--sung")).toBe("100%");
    time(0, true);
    expect(second.style.getPropertyValue("--sung")).toBe("0%");
    expect(first.style.getPropertyValue("--sung")).toBe("0%");
  }
);

it("应答和背景交替时即使没有主唱标记也应各占一轨", () => {
  const { rows } = createLyricTimeline({
    data: [line(100, "夜雨", true), { ...line(730, "微风"), isBG: true }]
  });
  const plan = planRibbon(rows);
  expect(plan[0]!.lanes.map((rows) => rows.map((r) => r.voice))).toEqual([["duet"], ["backing"]]);
});

it("长音跨过多行短句，短句结束不回退，七个同时激活的声部互不遮盖", () => {
  const data = [
    line(0, "一".repeat(50)),
    ...Array.from({ length: 14 }, (_, i) => line(500 + i * 800, "短句", true)),
    ...Array.from({ length: 6 }, () => line(12100, "和声", true))
  ];
  const { at, rows } = createLyricTimeline({ data });
  expect(at(11600).active.map((r) => r.order)).toEqual([0]);
  expect(at(11600).anchor?.order).toBe(14);
  expect(at(12500).active).toHaveLength(7);
  const plan = planRibbon(rows);
  expect(plan[0]!.lanes).toHaveLength(7);
  for (const lane of plan[0]!.lanes)
    for (let i = 1; i < lane.length; i++)
      expect(lane[i]!.line.startTime).toBeGreaterThanOrEqual(lane[i - 1]!.line.endTime);
});

it("横卷平滑经过很短的句间空隙，拖动仍按实测位置反查", () => {
  const m = createRibbonMetrics([
    { start: 0, end: 300, left: 0, right: 50 },
    { start: 310, end: 600, left: 120, right: 182 }
  ]);
  expect(m.follow(310) - m.follow(300)).toBeLessThan(16);
  expect(m.timeAt(120)).toBe(310);
  expect(m.follow(290)).toBeLessThan(m.follow(299));
});

it("英文空时标保留间距和定位，不改动原歌词", () => {
  const english = line(0, "甲乙丙");
  english.words[0]!.word = "north";
  english.words[1]!.word = "";
  english.words[2]!.word = "star";
  const { click, container } = setup(LyricMode.Ribbon, [english]);
  const space = container.querySelector('[data-word="300"]')!;
  expect(space.querySelector("ruby > span")?.textContent).toBe(" ");
  fireEvent.click(space);
  expect(click).toHaveBeenCalledWith(300);
  expect(english.words[1]!.word).toBe("");
});
