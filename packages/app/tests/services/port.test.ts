import { MainPortResolver } from "@mahiru/app/lib/port";

vi.mock("@/lib/log", () => ({ Log: { debug: vi.fn() } }));

const ports = (preferred = 8831, count = 5) =>
  MainPortResolver.candidates({ preferred, gap: 10, count });

it("候选端口包含首选值，按步长递增且不越过上限", () => {
  expect([...ports()]).toEqual([8831, 8841, 8851, 8861, 8871]);
  expect([...ports(65525)]).toEqual([65525, 65535]);
  expect([...ports(0)]).toEqual([]);
  expect([...ports(8831, 0)]).toEqual([]);
});

it("首选端口被占用时探测下一个，找到空闲端口即停止", async () => {
  using available = vi
    .spyOn(MainPortResolver, "available")
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true);
  await expect(MainPortResolver.resolve("ncm", ports(8829))).resolves.toBe(8839);
  expect(available.mock.calls.map(([port]) => port)).toEqual([8829, 8839]);
});
