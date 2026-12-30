use crate::llm::models::ChatToolCall;
use serde_json::Value;

// 允许换参数、换来源纠错，同时缩短无变化的重复调用。一次模型回复算一步，
// 同一步并行调用多个工具不会重复消耗失败预算。
const MAX_FAILED_STEPS: usize = 6;
const MAX_REPEATED_STEPS: usize = 3;

#[derive(PartialEq)]
pub(super) struct ToolOutcome {
    name: String,
    args: Value,
    result: String,
    succeeded: bool,
}

impl ToolOutcome {
    pub(super) fn new(call: &ChatToolCall, result: &str, succeeded: bool) -> Self {
        Self {
            name: call.name.clone(),
            args: call.args.clone(),
            result: result.to_string(),
            succeeded,
        }
    }
}

#[derive(Default)]
pub(super) struct ToolProgress {
    failed_steps: usize,
    failed_lookups: usize,
    repeated_steps: usize,
    previous: Vec<ToolOutcome>,
}

impl ToolProgress {
    pub(super) fn lookup_limit_reached(&self) -> bool {
        // 只读查询也可能先触发重复保护，此时仍应给模型一次无工具答复的机会。
        self.failed_lookups >= MAX_FAILED_STEPS
            || (self.repeated_steps >= MAX_REPEATED_STEPS
                && self.failed_lookups >= MAX_REPEATED_STEPS)
    }

    pub(super) fn observe(&mut self, outcomes: Vec<ToolOutcome>) -> Option<String> {
        let only_failed_lookups = !outcomes.is_empty()
            && outcomes.iter().all(|o| {
                !o.succeeded
                    && matches!(
                        o.name.as_str(),
                        "aira-music__agent-tool-bangumi" | "aira-music__agent-tool-web-snapshot"
                    )
            });
        self.failed_lookups = if only_failed_lookups {
            self.failed_lookups + 1
        } else {
            0
        };
        if outcomes.is_empty() {
            self.failed_steps = 0;
            self.repeated_steps = 0;
            self.previous.clear();
            return None;
        }
        if outcomes.iter().any(|outcome| outcome.succeeded) {
            self.failed_steps = 0;
        } else {
            self.failed_steps += 1;
        }
        if self.repeats(&outcomes) {
            self.repeated_steps += 1;
        } else {
            self.repeated_steps = 1;
        }
        self.previous = outcomes;
        if self.repeated_steps >= MAX_REPEATED_STEPS {
            return Some(format!(
                "相同工具与参数连续 {MAX_REPEATED_STEPS} 步返回相同结果，未取得进展，已停止重复调用"
            ));
        }
        if self.failed_steps >= MAX_FAILED_STEPS {
            return Some(format!(
                "工具调用连续 {MAX_FAILED_STEPS} 步全部失败，已停止本轮。请根据工具错误修正请求后重试"
            ));
        }
        None
    }

    fn repeats(&self, outcomes: &[ToolOutcome]) -> bool {
        if outcomes.len() != self.previous.len() {
            return false;
        }
        // 同批工具的顺序与 call ID 都不表示新进展，参数和实际结果才是。
        let mut matched = vec![false; outcomes.len()];
        self.previous.iter().all(|previous| {
            let found = outcomes
                .iter()
                .enumerate()
                .find(|(index, outcome)| !matched[*index] && previous == *outcome);
            if let Some((index, _)) = found {
                matched[index] = true;
                true
            } else {
                false
            }
        })
    }
}
