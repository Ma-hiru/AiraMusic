use gpui::{prelude::*, *};
use std::ops::Range;

/// GPUI 的平台输入协议使用 UTF-16，编辑、绘制和 Rust 字符串切片使用 UTF-8。
/// 代理对中间的偏移会收拢到字符边界，避免输入法回传旧选区时切断字符。
fn byte_at(text: &str, offset: usize) -> usize {
    let mut units = 0;
    for (i, ch) in text.char_indices() {
        units += ch.len_utf16();
        if units > offset {
            return i;
        }
    }
    text.len()
}
pub struct Search {
    pub value: String,
    pub focus: FocusHandle,
    pub marked: Option<Range<usize>>,
    selection: Range<usize>,
    caret_visible: bool,
    blink: Option<Task<()>>,
    layout: Option<(ShapedLine, Point<Pixels>)>,
}
impl Search {
    pub fn new(cx: &mut Context<Self>) -> Self {
        let mut input = Self {
            caret_visible: true,
            blink: None,
            value: String::new(),
            focus: cx.focus_handle(),
            selection: 0..0,
            marked: None,
            layout: None,
        };
        input.reset_caret(cx);
        input
    }
    fn reset_caret(&mut self, cx: &mut Context<Self>) {
        self.caret_visible = true;
        // 输入和移动插入点都会取消旧的闪烁任务，光标立即可见，窗口销毁时任务一并释放。
        self.blink = Some(cx.spawn(async move |this, cx| {
            loop {
                cx.background_executor()
                    .timer(std::time::Duration::from_millis(500))
                    .await;
                if this
                    .update(cx, |this, cx| {
                        this.caret_visible = !this.caret_visible;
                        cx.notify();
                    })
                    .is_err()
                {
                    break;
                }
            }
        }));
    }
    fn bytes(&self, range: Range<usize>) -> Range<usize> {
        byte_at(&self.value, range.start)..byte_at(&self.value, range.end.max(range.start))
    }
    fn units(&self, i: usize) -> usize {
        self.value[..i].encode_utf16().count()
    }
    fn replace(
        &mut self,
        range: Option<Range<usize>>,
        text: &str,
        marked: bool,
        selected: Option<Range<usize>>,
        win: &Window,
        cx: &mut Context<Self>,
    ) {
        let target = range
            .map(|r| self.bytes(r))
            .or_else(|| self.marked.take())
            .unwrap_or(self.selection.clone());
        let start = target.start;
        let text: String = text.chars().filter(|c| !c.is_control()).take(512).collect();
        let end = start + text.len();
        self.value.replace_range(target, &text);
        self.marked = (marked && !text.is_empty()).then_some(start..end);
        // 输入法选区是相对于本次组合串的，不是相对于整行。
        self.selection = selected
            .map(|r| start + byte_at(&text, r.start)..start + byte_at(&text, r.end.max(r.start)))
            .unwrap_or(end..end);
        win.notify_text_input_changed(&self.focus);
        self.reset_caret(cx);
        cx.notify();
    }
    fn key(&mut self, e: &KeyDownEvent, win: &mut Window, cx: &mut Context<Self>) {
        if self.marked.is_some() {
            return;
        }
        let cmd = e.keystroke.modifiers.platform || e.keystroke.modifiers.control;
        let start = self.selection.start;
        let end = self.selection.end;
        let prev = self.value[..start]
            .char_indices()
            .next_back()
            .map_or(0, |(i, _)| i);
        let next = end + self.value[end..].chars().next().map_or(0, char::len_utf8);
        match e.keystroke.key.as_str() {
            "a" if cmd => self.selection = 0..self.value.len(),
            "v" if cmd => {
                if let Some(item) = cx.read_from_clipboard() {
                    self.paste(item, win, cx)
                }
            }
            "c" | "x" if cmd => {
                if start != end {
                    cx.write_to_clipboard(ClipboardItem::new_string(
                        self.value[self.selection.clone()].to_owned(),
                    ));
                    if e.keystroke.key == "x" {
                        self.replace_text_in_range(None, "", win, cx);
                    }
                }
            }
            "backspace" | "delete" => {
                if start == end {
                    self.selection = if e.keystroke.key == "backspace" {
                        prev..end
                    } else {
                        start..next
                    };
                }
                self.replace_text_in_range(None, "", win, cx);
            }
            "home" => self.selection = 0..0,
            "end" => self.selection = self.value.len()..self.value.len(),
            "left" => {
                let i = if start != end { start } else { prev };
                self.selection = i..i;
            }
            "right" => {
                let i = if start != end { end } else { next };
                self.selection = i..i;
            }
            _ => return,
        }
        cx.stop_propagation();
        win.prevent_default();
        win.notify_text_selection_changed(&self.focus);
        self.reset_caret(cx);
        cx.notify();
    }
}
impl EntityInputHandler for Search {
    fn text_for_range(
        &mut self,
        r: Range<usize>,
        actual: &mut Option<Range<usize>>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<String> {
        let b = self.bytes(r);
        *actual = Some(self.units(b.start)..self.units(b.end));
        Some(self.value[b].to_owned())
    }
    fn selected_text_range(
        &mut self,
        _: bool,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<UTF16Selection> {
        Some(UTF16Selection {
            range: self.units(self.selection.start)..self.units(self.selection.end),
            reversed: false,
        })
    }
    fn marked_text_range(&self, _: &mut Window, _: &mut Context<Self>) -> Option<Range<usize>> {
        self.marked
            .as_ref()
            .map(|r| self.units(r.start)..self.units(r.end))
    }
    fn set_selected_text_range(&mut self, r: Range<usize>, w: &mut Window, cx: &mut Context<Self>) {
        self.selection = self.bytes(r);
        w.notify_text_selection_changed(&self.focus);
        self.reset_caret(cx);
        cx.notify();
    }
    fn text_length_utf16(&mut self, _: &mut Window, _: &mut Context<Self>) -> Option<usize> {
        Some(self.units(self.value.len()))
    }
    fn unmark_text(&mut self, w: &mut Window, cx: &mut Context<Self>) {
        self.marked = None;
        w.notify_text_input_changed(&self.focus);
        self.reset_caret(cx);
        cx.notify();
    }
    fn replace_text_in_range(
        &mut self,
        r: Option<Range<usize>>,
        s: &str,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.replace(r, s, false, None, w, cx);
    }
    fn replace_and_mark_text_in_range(
        &mut self,
        r: Option<Range<usize>>,
        s: &str,
        sel: Option<Range<usize>>,
        w: &mut Window,
        cx: &mut Context<Self>,
    ) {
        self.replace(r, s, true, sel, w, cx);
    }
    fn bounds_for_range(
        &mut self,
        r: Range<usize>,
        bounds: Bounds<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<Bounds<Pixels>> {
        let (line, origin) = self.layout.as_ref()?;
        let b = self.bytes(r);
        Some(Bounds::from_corners(
            point(origin.x + line.x_for_index(b.start), bounds.top()),
            point(origin.x + line.x_for_index(b.end), bounds.bottom()),
        ))
    }
    fn character_index_for_point(
        &mut self,
        p: Point<Pixels>,
        _: &mut Window,
        _: &mut Context<Self>,
    ) -> Option<usize> {
        let (line, origin) = self.layout.as_ref()?;
        if line.text.as_ref() != self.value {
            return None;
        }
        Some(self.units(line.closest_index_for_x(p.x - origin.x)))
    }
}
impl Render for Search {
    fn render(&mut self, _: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let entity = cx.entity();
        div()
            .flex_1()
            .min_w_0()
            .h(px(30.))
            .overflow_hidden()
            .track_focus(&self.focus)
            .cursor(CursorStyle::IBeam)
            .on_key_down(cx.listener(Self::key))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, e: &MouseDownEvent, w, cx| {
                    w.focus(&this.focus, cx);
                    if let Some(i) = this.character_index_for_point(e.position, w, cx) {
                        this.set_selected_text_range(i..i, w, cx);
                    }
                }),
            )
            .child(
                canvas(
                    |_, _, _| {},
                    move |area, _, win, cx| {
                        let input = entity.read(cx);
                        win.handle_input(
                            &input.focus,
                            ElementInputHandler::new(area, entity.clone()),
                            cx,
                        );
                        let blank = input.value.is_empty();
                        let text: SharedString = if blank {
                            "搜索播放列表中的歌曲、歌手或专辑".into()
                        } else {
                            input.value.clone().into()
                        };
                        let run = TextRun {
                            len: text.len(),
                            font: win.text_style().font(),
                            color: if blank {
                                crate::state::GlobalState::colors(cx).muted.opacity(0.78)
                            } else {
                                crate::state::GlobalState::colors(cx).text
                            },
                            background_color: None,
                            underline: None,
                            strikethrough: None,
                        };
                        let line = win.text_system().shape_line(text, px(17.), &[run], None);
                        let cursor = line.x_for_index(input.selection.end);
                        let origin = point(
                            area.left() - (cursor - area.size.width + px(3.)).max(px(0.)),
                            area.top(),
                        );
                        let x = origin.x + cursor;
                        if !input.selection.is_empty() {
                            win.paint_quad(fill(
                                Bounds::from_corners(
                                    point(
                                        origin.x + line.x_for_index(input.selection.start),
                                        area.top(),
                                    ),
                                    point(x, area.bottom()),
                                ),
                                crate::state::GlobalState::colors(cx)
                                    .secondary
                                    .opacity(0.32),
                            ));
                        } else if input.caret_visible && input.focus.is_focused(win) {
                            win.paint_quad(fill(
                                Bounds::new(point(x, area.top() + px(5.)), size(px(1.5), px(20.))),
                                crate::state::GlobalState::accent(cx),
                            ));
                        }
                        if let Some(m) = &input.marked {
                            win.paint_quad(fill(
                                Bounds::new(
                                    point(
                                        origin.x + line.x_for_index(m.start),
                                        area.bottom() - px(3.),
                                    ),
                                    size(
                                        line.x_for_index(m.end) - line.x_for_index(m.start),
                                        px(1.),
                                    ),
                                ),
                                white(),
                            ));
                        }
                        let _ =
                            line.paint(origin, area.size.height, TextAlign::Left, None, win, cx);
                        entity.update(cx, |input, _| input.layout = Some((line, origin)));
                    },
                )
                .size_full(),
            )
    }
}

#[cfg(test)]
mod tests {
    use super::byte_at;

    #[test]
    fn utf16_keeps_character_boundaries() {
        let s = "海🎵空";
        assert_eq!(
            [0, 1, 2, 3, 4, 99].map(|n| byte_at(s, n)),
            [0, 3, 3, 7, 10, 10]
        );
    }
}
