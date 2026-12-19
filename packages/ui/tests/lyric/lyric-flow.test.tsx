import { createRef } from "react";
import { act, render, screen, cleanup, fireEvent } from "@testing-library/react";
import { createFlowTimeline } from "@mahiru/ui/common/components/display/lyric-flow/timeline";
import LyricFlow, { type LyricFlowRef } from "@mahiru/ui/common/components/display/lyric-flow";
import type { LyricRef } from "@mahiru/ui/common/components/display/lyric";

vi.mock("@/common/hooks/use-window-visible", () => ({ useWindowVisible: () => true }));
afterEach(cleanup);

function line(word: string, startTime: number, endTime: number, isBG = false): LyricLine {
  return {
    startTime,
    endTime,
    isBG,
    words: [{ word, startTime, endTime }],
    translatedLyric: "",
    romanLyric: ""
  };
}

it("保留跨过多条短句的主唱，并按起唱时间排列所有并唱行", () => {
  const backing = Array.from({ length: 6 }, (_, index) =>
    line(`声部 ${index + 1}`, 5000 + 60 * index, 6500 + 400 * index, true)
  );
  const timeline = createFlowTimeline({
    data: [
      line("持续的主唱", 0, 9000),
      ...Array.from({ length: 12 }, (_, index) =>
        line("短句", 200 + index * 200, 260 + index * 200, true)
      ),
      ...backing,
      line("下一句", 9200, 10000)
    ]
  });
  const seek = (time: number) => {
    timeline.timeManager.setCurrentTime(time);
    timeline.timeManager.update(0);
    return timeline.readScene();
  };

  const crowded = seek(5600);
  expect(crowded.lead?.line.words[0]?.word).toBe("持续的主唱");
  expect(crowded.active).toHaveLength(7);
  const remaining = seek(6600);
  expect(remaining.active).toHaveLength(6);
  expect(remaining.active).toEqual([crowded.active[0], ...crowded.active.slice(2)]);
  expect(seek(8950).active).toHaveLength(1);
  expect(seek(9400).current?.line.words[0]?.word).toBe("下一句");
  expect(seek(5600).active).toHaveLength(7);
});

it("增加和声时保留主唱和已有唱词的节点", async () => {
  const ref = createRef<LyricRef>();
  const lyric: NeteaseLyricModel = {
    data: [
      line("主唱一直在唱", 0, 8100),
      line("先接入的和声", 1000, 7600, true),
      ...Array.from({ length: 4 }, (_, index) =>
        line(`和声 ${index + 2}`, 2000 + index * 300, 6000 + index * 250, true)
      )
    ],
    rmExisted: false,
    tlExisted: false,
    noteExisted: false
  };
  const { container } = render(
    <LyricFlow ref={ref} lyric={lyric} rmActive={false} tlActive={false} noteActive={false} />
  );
  const seek = (time: number) =>
    act(async () => {
      ref.current!.setCurrentTime(time);
      ref.current!.calcLayout();
    });
  await seek(1500);
  const main = screen.getByText("主唱一直在唱").closest(".lyric-flow__slot");
  const harmony = screen.getByText("先接入的和声").closest(".lyric-flow__slot");
  await seek(3500);
  expect(container.querySelectorAll('[data-role="current"], [data-role="response"]')).toHaveLength(
    6
  );
  expect(container.querySelector('[data-lead="true"]')).toBe(main);
  expect(screen.getByText("先接入的和声").closest(".lyric-flow__slot")).toBe(harmony);
});

it("手动跳转时把主唱带回视窗，暂停和连续推进时保留手动滚动位置", () => {
  const ref = createRef<LyricFlowRef>();
  const lyric: NeteaseLyricModel = {
    data: [line("长主唱", 0, 4000), line("下一句", 4000, 6000)],
    rmExisted: false,
    tlExisted: false,
    noteExisted: false
  };
  render(
    <LyricFlow ref={ref} lyric={lyric} rmActive={false} tlActive={false} noteActive={false} />
  );
  const stage = screen.getByLabelText("播放歌词");
  const lead = screen.getByText("长主唱").closest("[data-lead=true]")!;
  Object.defineProperty(stage, "clientHeight", { value: 180 });
  Object.defineProperties(lead, {
    offsetTop: { value: 30 },
    offsetHeight: { value: 60 }
  });

  stage.scrollTop = 130;
  act(() => ref.current!.update(300));
  act(() => ref.current!.calcLayout(false));
  expect(stage.scrollTop).toBe(130);

  act(() => {
    ref.current!.setCurrentTime(400);
    ref.current!.calcLayout();
  });
  expect(stage.scrollTop).toBe(30);
});

it("制作信息在自己的视窗内连续切换，交接间没有空拍", async () => {
  const ref = createRef<LyricRef>();
  const lyric: NeteaseLyricModel = {
    data: [line("第一句正文", 2000, 4000)],
    embeds: [
      { t: 0, position: 0, c: [{ tx: "作词：夜航" }] },
      { t: 1000, position: 1, c: [{ tx: "作曲：晨光" }] }
    ],
    rmExisted: false,
    tlExisted: false,
    noteExisted: false
  };
  const { container } = render(
    <LyricFlow ref={ref} lyric={lyric} rmActive={false} tlActive={false} noteActive={false} />
  );
  const seek = (time: number) =>
    act(async () => {
      ref.current!.setCurrentTime(time);
      ref.current!.calcLayout();
    });
  const credits = container.querySelector(".lyric-flow__credits");
  await seek(999.5);
  expect(withinCredits("作词：夜航")).toBe(credits);
  await seek(1000);
  expect(withinCredits("作曲：晨光")).toBe(credits);
  await seek(2000);
  expect(screen.getByText("第一句正文").closest('[data-role="current"]')).not.toBeNull();

  function withinCredits(text: string) {
    return screen.getByText(text).closest(".lyric-flow__credits");
  }
});

it("让持续的对唱换到上方并保留逐词进度，唱完后仍靠右", async () => {
  const ref = createRef<LyricRef>();
  const lyric = {
    data: [
      line("第一句主唱", 0, 3000),
      {
        ...line("长音", 1000, 7000),
        isDuet: true,
        words: [
          { word: "接", startTime: 1000, endTime: 1500 },
          { word: "长音", startTime: 1500, endTime: 7000 }
        ]
      },
      line("第二句主唱", 3000, 8500),
      line("下一句主唱", 8500, 9100)
    ]
  } as NeteaseLyricModel;
  const { container } = render(
    <LyricFlow ref={ref} lyric={lyric} rmActive={false} tlActive={false} noteActive={false} />
  );
  const seek = (time: number) =>
    act(async () => {
      ref.current!.setCurrentTime(time);
      ref.current!.update(0);
    });
  await seek(2600);
  const duet = container.querySelector("[data-role=response]");
  const word = screen.getByText("长音");
  expect(duet).toHaveAttribute("data-side", "right");
  expect(duet?.querySelector("time")).toHaveTextContent("0:07");
  expect(word.style.getPropertyValue("--flow-word-progress")).toBe("20%");

  await seek(3150);
  expect(container.querySelector("[data-role=current]")).toBe(duet);
  expect(screen.getByText("长音")).toBe(word);
  expect(word.style.getPropertyValue("--flow-word-progress")).toBe("30%");
  expect(container.querySelector("[data-role=response]")).toHaveAttribute("data-side", "left");
  expect(container.querySelector("[data-role=response] time")).toHaveTextContent("0:08");

  await seek(7600);
  expect(container.querySelector('[data-role="previous"][data-side="right"]')).toBe(duet);
  expect(duet?.querySelector("time")).toBeNull();
});

it("进入间奏时保留上一句和下一句，出间奏后继续使用下一句节点", async () => {
  const ref = createRef<LyricRef>();
  const lyric: NeteaseLyricModel = {
    data: [
      line("先唱完", 0, 3000),
      line("长和声", 1000, 4500, true),
      line("后接的主唱", 3000, 4100),
      line("下一句", 10500, 12000)
    ],
    rmExisted: false,
    tlExisted: false,
    noteExisted: false
  };
  const { container } = render(
    <LyricFlow
      ref={ref}
      font="serif"
      lyric={lyric}
      rmActive={false}
      tlActive={false}
      noteActive={false}
    />
  );
  const seek = (time: number) =>
    act(async () => {
      ref.current!.setCurrentTime(time);
      ref.current!.calcLayout();
    });

  await seek(4300);
  const previous = container.querySelector("[data-role=current]");
  const next = container.querySelector("[data-role=next]");
  expect(previous).toHaveTextContent("长和声");
  await seek(5500);
  expect(screen.getByText("间奏").closest("[data-font]")).toHaveAttribute("data-font", "serif");
  expect(container.querySelector("[data-role=previous]")).toBe(previous);
  expect(container.querySelector("[data-role=next]")).toBe(next);
  await seek(10800);
  expect(container.querySelector("[data-role=current]")).toBe(next);
});

it("借助原时钟跳转、逐词着色，并独立处理翻译、音译和注音", () => {
  const ref = createRef<LyricRef>();
  const onWordClick = vi.fn();
  const data: NeteaseLyricModel = {
    data: [
      {
        ...line("声", 1000, 3200),
        words: [
          { word: "声", startTime: 1000, endTime: 2000, romanWord: "ko e" },
          { word: "（こえ）", startTime: 1000, endTime: 2000, inlineNote: true },
          { word: "を", startTime: 2000, endTime: 3200, romanWord: "wo" }
        ],
        romanLyric: "koe wo",
        translations: [
          { language: "en", text: "A voice" },
          { language: "zh-Hans", text: "声响" }
        ],
        translatedLyric: "声响"
      },
      line("次の行", 3300, 4200)
    ],
    rmExisted: true,
    tlExisted: true,
    noteExisted: true
  };
  const mount = (language: string, noteActive: boolean) => (
    <LyricFlow
      ref={ref}
      lyric={data}
      noteActive={noteActive}
      tlLanguages={[language]}
      onWordClick={onWordClick}
      rmActive
      tlActive
    />
  );
  const view = render(mount("en", true));
  act(() => {
    ref.current!.setCurrentTime(1500);
    ref.current!.update(0);
  });
  expect(screen.getByText("A voice")).toHaveAttribute("lang", "en");
  expect(screen.queryByText("声响")).not.toBeInTheDocument();
  expect(screen.getByText("koe wo")).toBeInTheDocument();
  const note = screen.getByText("こえ");
  const word = screen.getByText("声");
  expect(note.closest("rt")).not.toBeNull();
  expect(note.closest("[data-flow-word]")).toBe(word.closest("[data-flow-word]"));
  expect(screen.queryByText("ko e")).not.toBeInTheDocument();
  const progress = () =>
    screen
      .getByText("声")
      .closest<HTMLElement>("[data-flow-word]")
      ?.style.getPropertyValue("--flow-word-progress");
  expect(progress()).toBe("50%");
  act(() => ref.current!.update(700));
  expect(progress()).toBe("100%");
  act(() => {
    ref.current!.setCurrentTime(1400);
    ref.current!.update(0);
  });
  expect(progress()).toBe("40%");
  fireEvent.click(screen.getByText("を"));
  expect(onWordClick).toHaveBeenCalledWith(2000);

  view.rerender(mount("zh-Hans", false));
  expect(screen.getByText("声响")).toHaveAttribute("lang", "zh-Hans");
  expect(screen.getByText("koe wo")).toBeInTheDocument();
  expect(screen.queryByText("こえ")).not.toBeInTheDocument();
  act(() => {
    ref.current!.setCurrentTime(3400);
    ref.current!.calcLayout();
  });
  expect(view.container.querySelector("[data-role=current]")).toHaveTextContent("次の行");
});
