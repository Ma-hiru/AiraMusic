#[derive(Default)]
pub(super) struct Ribbon {
    points: Vec<[f64; 2]>,
    cursors: [usize; 9],
}

impl Ribbon {
    pub fn is_empty(&self) -> bool {
        self.points.is_empty()
    }
    pub fn update(&mut self, points: &[f64]) {
        self.points.clear();
        self.points.extend_from_slice(points.as_chunks::<2>().0);
        self.cursors.fill(0);
    }

    /// 使用拖动定位的同一批字框锚点。保留原来 ±96ms 的九点三角权重，
    /// 各采样点只往前推进自己的游标，反跳或重测量才重新二分。
    pub fn position(&mut self, time: f64, reset: bool) -> f64 {
        let Some(first) = self.points.first() else {
            return 0.0;
        };
        let mut total = 0.0;
        for (i, cursor) in self.cursors.iter_mut().enumerate() {
            let t = time + (i as f64 - 4.0) * 24.0;
            if reset || *cursor == 0 {
                *cursor = self.points.partition_point(|p| p[0] < t);
            } else {
                while *cursor < self.points.len() && self.points[*cursor][0] < t {
                    *cursor += 1;
                }
            }
            let x = if *cursor == 0 {
                first[1]
            } else if let Some(b) = self.points.get(*cursor) {
                let a = self.points[*cursor - 1];
                a[1] + (b[1] - a[1]) * ((t - a[0]) / (b[0] - a[0]))
            } else {
                self.points[self.points.len() - 1][1]
            };
            total += x * (5 - i.abs_diff(4)) as f64;
        }
        total / 25.0
    }
}
