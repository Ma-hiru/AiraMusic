use wasm_bindgen::prelude::wasm_bindgen;

/// 曲线采样与样条插值由 Web 进度条和 macOS 原生进度条共用。
#[wasm_bindgen(js_name = "computeWaveSegments")]
pub fn compute_wave_segments(
    start_x: f64,
    wave_start_x: f64,
    end_x: f64,
    track_top: f64,
    density: f64,
    phase: f64,
    amplitude: f64,
) -> Vec<f32> {
    wave_progress::compute_wave_segments(
        start_x,
        wave_start_x,
        end_x,
        track_top,
        density,
        phase,
        amplitude,
    )
}

#[cfg(test)]
mod tests {
    use super::compute_wave_segments;

    #[test]
    fn curve_ends_at_progress_with_a_short_final_segment() {
        let segments = compute_wave_segments(8.0, 11.0, 20.0, 21.0, 1.0, 0.0, 1.0);
        assert_eq!(segments.len(), 5 * 6);
        assert!(segments[5] < 21.0);
        assert_eq!(segments[segments.len() - 2..], [20.0, 21.0]);
    }

    #[test]
    fn zero_amplitude_leaves_every_control_point_on_the_track() {
        let segments = compute_wave_segments(8.0, 11.0, 30.0, 21.0, 1.0, 0.0, 0.0);
        assert!(segments.iter().skip(1).step_by(2).all(|&y| y == 21.0));
        assert!(compute_wave_segments(8.0, 11.0, 11.0, 21.0, 1.0, 0.0, 1.0).is_empty());
    }
}
