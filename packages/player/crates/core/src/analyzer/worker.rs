use ringbuf::{
    HeapCons, HeapProd, HeapRb,
    traits::{Consumer, Observer, Producer, Split},
};
use std::{
    collections::VecDeque,
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering::Relaxed},
    },
    thread::{self, Thread},
    time::{Duration, Instant},
};
use tokio::sync::watch;
use wasm::spectrum::analyzer::SpectrumAnalyzer;

const WINDOW: usize = 2048;
const BANDS: usize = 64;

#[derive(Debug)]
pub struct SpectrumFrame {
    /// 换曲后由订阅方按会话编号丢弃上一首的结果。
    pub session_id: u64,
    pub sample_rate: u32,
    pub bands: Vec<f32>,
}

#[derive(Clone)]
pub(crate) struct SpectrumHub(Arc<Hub>);

struct Hub {
    frames: watch::Sender<Option<Arc<SpectrumFrame>>>,
    fps: AtomicU32,
    configuration: AtomicU64,
    next_activation: AtomicU64,
    // 只有控制和分析线程会访问这把锁。暂停或销毁流后，旧计算结果不能覆盖新状态。
    activation: Mutex<u64>,
}

impl SpectrumHub {
    pub fn new() -> Self {
        Self(Arc::new(Hub {
            frames: watch::channel(None).0,
            fps: AtomicU32::new(0),
            configuration: AtomicU64::new(0),
            next_activation: AtomicU64::new(1),
            activation: Mutex::new(0),
        }))
    }

    pub fn subscribe(&self) -> watch::Receiver<Option<Arc<SpectrumFrame>>> {
        self.0.frames.subscribe()
    }

    pub fn set_fps(&self, fps: u32) {
        let fps = fps.min(60);
        let _activation = self.0.activation.lock().expect("spectrum activation");
        let old = self.0.fps.swap(fps, Relaxed);
        if fps == 0 && old != 0 {
            self.0.configuration.fetch_add(1, Relaxed);
            self.0.frames.send_replace(None);
        }
    }

    fn publish(&self, activation: u64, configuration: u64, frame: Option<Arc<SpectrumFrame>>) {
        let current = self.0.activation.lock().expect("spectrum activation");
        if *current == activation
            && self.0.fps.load(Relaxed) > 0
            && self.0.configuration.load(Relaxed) == configuration
        {
            self.0.frames.send_replace(frame);
        }
    }
}

struct CaptureState {
    activation: AtomicU64,
    stopping: AtomicBool,
    dropped_samples: AtomicBool,
}

/// CPAL 只把已经消费的单声道样本写入预分配 SPSC。满时丢弃分析样本，播放继续。
pub(crate) struct SpectrumCapture {
    samples: HeapProd<f32>,
    state: Arc<CaptureState>,
    hub: SpectrumHub,
}

impl SpectrumCapture {
    pub fn enabled(&self) -> bool {
        self.hub.0.fps.load(Relaxed) > 0 && self.state.activation.load(Relaxed) > 0
    }

    pub fn push(&mut self, mono: f32) {
        if self.samples.try_push(mono).is_err() {
            self.state.dropped_samples.store(true, Relaxed);
        }
    }
}

/// 独立分析线程。持有最近 2048 个连续样本，共享与 WASM 相同的窗函数、增益与平滑。
pub(crate) struct SpectrumWorker {
    thread: Thread,
    state: Arc<CaptureState>,
    hub: SpectrumHub,
}

impl SpectrumWorker {
    pub fn spawn(
        hub: SpectrumHub,
        session_id: u64,
        sample_rate: u32,
    ) -> std::io::Result<(SpectrumCapture, Self)> {
        let (producer, consumer) = HeapRb::new((sample_rate as usize / 4).max(WINDOW * 2)).split();
        let state = Arc::new(CaptureState {
            activation: AtomicU64::new(0),
            stopping: AtomicBool::new(false),
            dropped_samples: AtomicBool::new(false),
        });
        let worker_state = state.clone();
        let worker_hub = hub.clone();
        let worker = thread::Builder::new()
            .name("audio-spectrum".into())
            .spawn(move || {
                analyze(consumer, worker_state, worker_hub, session_id, sample_rate);
            })?;
        Ok((
            SpectrumCapture {
                samples: producer,
                state: state.clone(),
                hub: hub.clone(),
            },
            Self {
                thread: worker.thread().clone(),
                state,
                hub,
            },
        ))
    }

    pub fn activate(&self) {
        if self.state.activation.load(Relaxed) != 0 {
            return;
        }
        let hub = &self.hub.0;
        let mut current = hub.activation.lock().expect("spectrum activation");
        let activation = hub.next_activation.fetch_add(1, Relaxed);
        *current = activation;
        hub.frames.send_replace(None);
        self.state.activation.store(activation, Relaxed);
        self.thread.unpark();
    }

    pub fn suspend(&self) {
        let activation = self.state.activation.swap(0, Relaxed);
        let mut current = self.hub.0.activation.lock().expect("spectrum activation");
        if activation != 0 && *current == activation {
            *current = 0;
            self.hub.0.frames.send_replace(None);
        }
    }
}

impl Drop for SpectrumWorker {
    fn drop(&mut self) {
        self.suspend();
        self.state.stopping.store(true, Relaxed);
        self.thread.unpark();
    }
}

fn analyze(
    mut samples: HeapCons<f32>,
    state: Arc<CaptureState>,
    hub: SpectrumHub,
    session_id: u64,
    sample_rate: u32,
) {
    let mut analyzer = SpectrumAnalyzer::new(WINDOW, BANDS, sample_rate as f32);
    let mut window = VecDeque::with_capacity(WINDOW);
    let mut active = (0, 0);
    let mut last_frame = None::<Instant>;
    while !state.stopping.load(Relaxed) {
        let fps = hub.0.fps.load(Relaxed);
        let activation = state.activation.load(Relaxed);
        let configuration = hub.0.configuration.load(Relaxed);
        if active != (activation, configuration) || state.dropped_samples.swap(false, Relaxed) {
            // 停顿、切流或积压导致时间轴不连续，清掉旧样本和增益历史。
            samples.skip(samples.occupied_len());
            window.clear();
            analyzer.reset();
            last_frame = None;
            active = (activation, configuration);
        }
        if activation == 0 || fps == 0 {
            thread::park_timeout(Duration::from_millis(50));
            continue;
        }

        let interval = Duration::from_secs_f32(1.0 / fps as f32);
        let has_samples = samples.occupied_len() != 0;
        for sample in samples.pop_iter() {
            if window.len() == WINDOW {
                window.pop_front();
            }
            window.push_back(sample);
        }
        if has_samples && window.len() == WINDOW {
            let elapsed = last_frame.map_or(interval, |last| last.elapsed());
            last_frame = Some(Instant::now());
            analyzer.set_frame_interval(elapsed.as_secs_f32() * 1000.0);
            let bands = analyzer.analyze_frame(window.make_contiguous());
            hub.publish(
                activation,
                configuration,
                Some(Arc::new(SpectrumFrame {
                    session_id,
                    sample_rate,
                    bands,
                })),
            );
        } else if last_frame.is_some_and(|last| last.elapsed() >= Duration::from_millis(90)) {
            // 设备欠载时暂停视觉更新，并等待完整的新窗口，避免跨断点拼接频谱。
            window.clear();
            analyzer.reset();
            last_frame = None;
            hub.publish(activation, configuration, None);
        }
        thread::park_timeout(interval);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn publishes_played_pcm_and_clears_frames_for_an_inactive_session() {
        let hub = SpectrumHub::new();
        let mut frames = hub.subscribe();
        let (mut capture, worker) = SpectrumWorker::spawn(hub.clone(), 7, 48_000).unwrap();
        worker.activate();
        assert!(!capture.enabled());
        hub.set_fps(60);
        assert!(capture.enabled());

        let frame = tokio::time::timeout(Duration::from_secs(2), async {
            let mut position = 0;
            loop {
                for _ in 0..1024 {
                    let sample = (position as f32 * 440.0 * std::f32::consts::TAU / 48_000.0).sin();
                    capture.push(sample);
                    position += 1;
                }
                if let Some(frame) = frames.borrow_and_update().clone() {
                    break frame;
                }
                tokio::time::sleep(Duration::from_millis(15)).await;
            }
        })
        .await
        .unwrap();

        assert_eq!(frame.session_id, 7);
        assert_eq!(frame.sample_rate, 48_000);
        assert_eq!(frame.bands.len(), 64);
        assert!(frame.bands.iter().all(|band| band.is_finite()));
        assert!(frame.bands.iter().any(|band| *band > 0.1));

        worker.suspend();
        assert!(!capture.enabled());
        assert!(frames.borrow_and_update().is_none());
        tokio::time::sleep(Duration::from_millis(40)).await;
        assert!(frames.borrow_and_update().is_none());
    }
}
