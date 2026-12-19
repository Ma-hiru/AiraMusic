import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import { positionPopover } from "@mahiru/ui/common/components/display/popover/position";
import Popover from "@mahiru/ui/common/components/display/popover";
import LayoutSwitch from "@mahiru/ui/wins/main/pages/player/layout-switch";

const updateSettings = vi.hoisted(() => vi.fn());
vi.mock("@/common/store/settings", () => ({
  useSettings: () => ({
    lyric: { mode: "vertical", vertical: { font: "serif" } },
    preference: { useWavePlayerProgress: true }
  }),
  settingsStoreSnapshot: () => ({ updateSettings })
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("歌词按钮只显示图标，菜单标出当前选择，切换保留字体和其他设置", () => {
  render(<LayoutSwitch />);
  const trigger = screen.getByRole("button", { name: "切换歌词排版" });
  expect(trigger.textContent).toBe("");
  fireEvent.click(trigger);
  const menu = screen.getByRole("menu", { name: "切换歌词排版" });
  expect(trigger).toHaveAttribute("aria-controls", menu.id);
  const current = screen.getByRole("menuitemradio", { checked: true });
  expect(current).toHaveTextContent("竖读");
  expect(current).toHaveFocus();
  expect(screen.getAllByRole("menuitemradio").map((el) => el.textContent)).toEqual([
    "经典",
    "接唱",
    "横卷",
    "竖读"
  ]);
  fireEvent.click(current);
  expect(updateSettings).not.toHaveBeenCalled();
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole("menuitemradio", { name: "横卷" }));
  expect(updateSettings).toHaveBeenCalledExactlyOnceWith({
    lyric: { mode: "ribbon", vertical: { font: "serif" } },
    preference: { useWavePlayerProgress: true }
  });
  expect(trigger).toHaveAttribute("aria-expanded", "false");
});

it("上下键循环跳过禁用项，Escape 归还焦点，不触发上层快捷键", () => {
  const onSelect = vi.fn();
  const key = vi.fn();
  render(
    <div onKeyDown={key}>
      <Popover
        label="动作"
        items={[
          { label: "前一项", onSelect },
          { label: "不可用", disabled: true, onSelect },
          { label: "后一项", onSelect }
        ]}>
        操作
      </Popover>
    </div>
  );
  const trigger = screen.getByRole("button");
  fireEvent.keyDown(trigger, { key: "ArrowUp" });
  const [first, , last] = screen.getAllByRole("menuitem");
  expect(last).toHaveFocus();
  fireEvent.keyDown(last!, { key: "ArrowDown" });
  expect(first).toHaveFocus();
  fireEvent.keyDown(first!, { key: "ArrowDown" });
  expect(last).toHaveFocus();
  fireEvent.keyDown(last!, { key: "Home" });
  expect(first).toHaveFocus();
  fireEvent.keyDown(first!, { key: "End" });
  expect(last).toHaveFocus();
  fireEvent.keyDown(last!, { key: "Escape" });
  expect(key).not.toHaveBeenCalled();
  expect(trigger).toHaveFocus();
  expect(onSelect).not.toHaveBeenCalled();
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
});

it("自定义浮层内部交互保留打开状态，可主动收起，外部点击不抢焦点", () => {
  render(
    <>
      <Popover
        label="选项"
        content={(close) => (
          <>
            <input aria-label="内容" />
            <button onClick={close}>完成</button>
          </>
        )}>
        选项
      </Popover>
      <button>外部</button>
    </>
  );
  const trigger = screen.getByRole("button", { name: "选项" });
  fireEvent.click(trigger);
  const input = screen.getByRole("textbox");
  fireEvent.pointerDown(input);
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "完成" }));
  expect(trigger).toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.pointerDown(document.body);
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(trigger);
  const outside = screen.getByRole("button", { name: "外部" });
  fireEvent.focusIn(outside);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(trigger).not.toHaveFocus();
  fireEvent.click(trigger);
  fireEvent.blur(window);
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("再次点击按钮或外部禁用时收起，重新启用不会自动打开菜单", () => {
  const action = (disabled: boolean) => (
    <Popover label="动作" disabled={disabled} items={[{ label: "执行", onSelect: vi.fn() }]}>
      动作
    </Popover>
  );
  const view = render(action(false));
  const trigger = screen.getByRole("button");
  fireEvent.click(trigger);
  expect(screen.getByRole("menu")).toBeInTheDocument();
  fireEvent.click(trigger);
  expect(screen.queryByRole("menu")).toBeNull();
  fireEvent.click(trigger);
  view.rerender(action(true));
  expect(screen.queryByRole("menu")).toBeNull();
  view.rerender(action(false));
  expect(trigger).toHaveAttribute("aria-expanded", "false");
});

it("贴边时翻到空间充足的一侧，靠边展开时仍留出安全距离", () => {
  const trigger = document.createElement("button");
  const panel = document.createElement("section");
  const { innerWidth: w, innerHeight: h } = window;
  const bounds = vi
    .spyOn(trigger, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(w - 30, h - 30, 20, 20));
  Object.defineProperties(panel, { offsetWidth: { value: 150 }, offsetHeight: { value: 88 } });
  positionPopover(trigger, panel, {});
  expect(panel.style.left).toBe(w - 158 + "px");
  expect(panel.style.top).toBe(h - 124 + "px");
  bounds.mockReturnValue(new DOMRect(6, 10, 92, 26));
  positionPopover(trigger, panel, { placement: "top", align: "end", matchWidth: true });
  expect(panel.style.left).toBe("8px");
  expect(panel.style.top).toBe("42px");
  expect(panel.style.width).toBe("92px");
});
