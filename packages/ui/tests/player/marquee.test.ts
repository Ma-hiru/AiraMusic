import { marqueeCycle } from "@mahiru/ui/common/hooks/use-marquee";
vi.mock("@/common/hooks/use-window-visible", () => ({ useWindowVisible: () => true }));

it("短标题和未测量完的隐藏窗口不启动跑马灯", () => {
  expect(marqueeCycle(86, 84, 28, 2000)).toBeUndefined();
  expect(marqueeCycle(140, 0, 28, 2000)).toBeUndefined();
  expect(marqueeCycle(140, 84, 0, 2000)).toBeUndefined();
});
it("首尾交叠时两份内容同速移动，只有第一轮开始前停留", () => {
  const cycle = marqueeCycle(140, 84, 28, 2000)!;
  expect(cycle).toMatchObject({ delay: 2000, distance: 161, duration: 5750 });
  const shift = (cycle.distance * 4000) / cycle.duration;
  expect(140 - shift).toBeGreaterThan(0);
  expect(cycle.distance - shift).toBeLessThan(84);
  expect(cycle.frames.map((f) => f.transform)).toEqual([
    "translate3d(0,0,0)",
    "translate3d(-161px,0,0)"
  ]);
  expect(marqueeCycle(480, 350, 28, 0)?.distance).toBe(508);
});
