// 同一个窗口的歌词与流体背景共享一次浏览器帧回调。每个订阅者自行决定
// 何时退出，背景仍按自身帧率上限绘制，歌词始终按音频的绝对时间定位。
type Draw = (now: number) => void;
const subscribers = new Set<Draw>();
let scheduled: number | undefined;

function schedule() {
  if (scheduled === undefined && subscribers.size && !document.hidden)
    scheduled = requestAnimationFrame(draw);
}

function draw(now: number) {
  scheduled = undefined;
  for (const paint of subscribers) {
    try {
      paint(now);
    } catch (error) {
      // 一个视图失败不能中断同一窗口的其他订阅者。
      subscribers.delete(paint);
      reportError(error);
    }
  }
  if (!subscribers.size) document.removeEventListener("visibilitychange", visibility);
  schedule();
}

function visibility() {
  if (document.hidden || !subscribers.size) {
    if (scheduled !== undefined) cancelAnimationFrame(scheduled);
    scheduled = undefined;
  } else schedule();
}

export function watchPlayerFrames(paint: Draw) {
  if (!subscribers.size) document.addEventListener("visibilitychange", visibility);
  subscribers.add(paint);
  schedule();
  return () => {
    subscribers.delete(paint);
    if (!subscribers.size) {
      document.removeEventListener("visibilitychange", visibility);
      visibility();
    }
  };
}
