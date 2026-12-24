use super::Spotlight;
use gpui::{Context, Pixels, Task};
use std::{ops::Range, time::Duration};

#[derive(Default)]
pub(super) struct VisibleCovers {
    shown: Range<usize>,
    pending: Option<(Range<usize>, Pixels)>,
    timer: Option<Task<()>>,
}

impl VisibleCovers {
    pub fn contains(&self, row: usize) -> bool {
        self.shown.contains(&row)
    }

    // GPUI 还会用第一项单独测量行高。列表最小高度足够容纳多行，
    // 多首时的单行测量不能抢占真实可见区的防抖计时器。
    pub fn update(
        &mut self,
        range: Range<usize>,
        count: usize,
        offset: Pixels,
        dragging: bool,
        cx: &mut Context<Spotlight>,
    ) {
        if range.len() == 1 && count > 1 {
            return;
        }
        if dragging {
            // 拖动途中的停顿也不加载，等释放后再确认最终范围。
            self.pending = None;
            self.timer = None;
            return;
        }
        let next = (range, offset);
        if self.pending.as_ref() == Some(&next) {
            return;
        }
        self.pending = Some(next);
        // 旧图随文字滚动，新行在停稳前只绘制占位。GPUI 会保留已创建的
        // image asset，不能指望离屏回收来取消已经提交的下载。
        self.timer = Some(cx.spawn(async move |view, cx| {
            cx.background_executor()
                .timer(Duration::from_millis(120))
                .await;
            let _ = view.update(cx, |view, cx| {
                let state = &mut view.covers;
                if let Some((range, _)) = &state.pending
                    && state.shown != *range
                {
                    state.shown = range.clone();
                    cx.notify();
                }
            });
        }));
    }
}
