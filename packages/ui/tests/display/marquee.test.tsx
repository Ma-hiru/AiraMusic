import { act, render, cleanup, fireEvent } from "@testing-library/react";
import Marquee from "@mahiru/ui/common/components/display/marquee";

vi.mock("@/common/hooks/use-window-visible", () => ({
  useWindowVisible: () => true
}));

class ResizeObserverMock {
  observe = vi.fn();
  disconnect = vi.fn();

  constructor(readonly callback: ResizeObserverCallback) {
    observers.push(this);
  }
}

let observers: ResizeObserverMock[];
let animation: {
  play: ReturnType<typeof vi.fn>;
  pause: ReturnType<typeof vi.fn>;
  cancel: ReturnType<typeof vi.fn>;
};
let animate: ReturnType<typeof vi.fn>;

beforeEach(() => {
  observers = [];
  animation = { pause: vi.fn(), play: vi.fn(), cancel: vi.fn() };
  animate = vi.fn(() => animation);
  vi.stubGlobal("ResizeObserver", ResizeObserverMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function resize(container: HTMLElement, width = 100) {
  const inner = container.firstElementChild!;
  const original = inner.firstElementChild!;
  Object.defineProperty(container, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(original, "offsetWidth", { configurable: true, value: 300 });
  Object.defineProperty(inner, "animate", { configurable: true, value: animate });
  const observer = observers.at(-1)!;
  act(() => observer.callback([], observer as unknown as ResizeObserver));
}

it.each(["text", "children"] as const)(
  "starts scrolling when initially empty %s appears and restarts after it disappears",
  (content) => {
    const text = "TV 动画《示例》片尾曲";
    const view = (filled: boolean) =>
      content === "text" ? (
        <Marquee text={filled ? text : undefined} />
      ) : (
        <Marquee>{filled ? text : null}</Marquee>
      );
    const { rerender, container } = render(view(false));
    expect(container).toBeEmptyDOMElement();
    expect(observers).toHaveLength(0);

    rerender(view(true));
    expect(observers).toHaveLength(1);
    const observer = observers[0]!;
    const title = container.querySelector("h1")!;
    expect(observer.observe).toHaveBeenCalledWith(title);
    expect(observer.observe).toHaveBeenCalledWith(title.firstElementChild!.firstElementChild);
    resize(title);
    expect(animate).toHaveBeenCalledTimes(1);

    fireEvent.mouseEnter(title);
    expect(animation.pause).toHaveBeenCalledTimes(1);
    fireEvent.mouseLeave(title);
    expect(animation.play).toHaveBeenCalled();

    rerender(view(false));
    expect(container).toBeEmptyDOMElement();
    expect(observer.disconnect).toHaveBeenCalledTimes(1);
    expect(animation.cancel).toHaveBeenCalledTimes(1);

    rerender(view(true));
    expect(observers).toHaveLength(2);
    resize(container.querySelector("h1")!);
    expect(animate).toHaveBeenCalledTimes(2);
  }
);

it("长内容在两端都能点击，放宽后移除副本并保持原节点", () => {
  const open = vi.fn();
  const { container } = render(
    <Marquee as="div">
      <span>演唱者</span>
      <button onClick={open}>
        <b>歌手</b>
      </button>
    </Marquee>
  );
  const viewport = container.firstElementChild as HTMLElement;
  const original = viewport.querySelector("button")!;
  expect(viewport.querySelectorAll("button")).toHaveLength(1);
  resize(viewport);
  const copy = viewport.querySelector('[aria-hidden="true"]') as HTMLElement;
  expect(copy.style.left).toBe("325px");
  fireEvent.click(original);
  fireEvent.click(copy.querySelector("b")!);
  expect(open).toHaveBeenCalledTimes(2);
  expect(copy.querySelector("button")!.tabIndex).toBe(-1);
  resize(viewport, 350);
  expect(viewport.querySelectorAll("button")).toHaveLength(1);
  expect(viewport.querySelector("button")).toBe(original);
  expect(animation.cancel).toHaveBeenCalledOnce();
});

it("keeps explicitly disabled content stopped until it is enabled", () => {
  const { rerender, container } = render(<Marquee options={{ disable: true }} />);
  rerender(<Marquee text="TV 动画《示例》片尾曲" options={{ disable: true }} />);
  expect(observers).toHaveLength(0);
  expect(animate).not.toHaveBeenCalled();

  rerender(<Marquee text="TV 动画《示例》片尾曲" options={{ disable: false }} />);
  expect(observers).toHaveLength(1);
  resize(container.querySelector("h1")!);
  expect(animate).toHaveBeenCalledTimes(1);
});

it("禁用后重新开启时，测量前不复用上一次的长文本副本", () => {
  const { rerender, container } = render(<Marquee text="较长的歌名" />);
  const root = container.querySelector("h1")!;
  resize(root);
  expect(root.querySelector("[aria-hidden]")).not.toBeNull();
  rerender(<Marquee text="短" options={{ disable: true }} />);
  rerender(<Marquee text="短" />);
  expect(root.querySelector("[aria-hidden]")).toBeNull();
});

it("副本更新后新增的链接仍然跳过键盘焦点，原件不受影响", async () => {
  const { rerender, container } = render(<Marquee>歌手</Marquee>);
  resize(container.querySelector("h1")!);
  rerender(
    <Marquee>
      <a href="#artist">歌手</a>
    </Marquee>
  );
  await act(async () => {});
  const links = container.querySelectorAll("a");
  expect([...links].map((link) => link.tabIndex)).toEqual([0, -1]);
});
