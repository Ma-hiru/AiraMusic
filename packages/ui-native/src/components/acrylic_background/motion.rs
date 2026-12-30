use std::f32::consts::TAU;

pub(super) fn layer(index: usize, seconds: f32) -> (f32, f32, f32) {
    let (x, y, side, cycle, delay) = [
        (0.2, 0.20, 0.78, 42., 7.),
        (0.78, 0.68, 0.92, -58., 23.),
        (0.55, 0.98, 0.68, 73., 41.),
    ][index];
    let phase = TAU * (seconds + delay) / cycle;
    (
        x + phase.sin() * 0.16,
        y + phase.cos() * 0.22,
        side * (1. + phase.cos() * 0.13),
    )
}
