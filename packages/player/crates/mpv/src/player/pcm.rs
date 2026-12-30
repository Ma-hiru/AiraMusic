use super::event::MpvPlayerSessionID;
use super::{Error, Result};
use rsmpv::Mpv;
use std::{
    ffi::c_void,
    panic::{AssertUnwindSafe, catch_unwind},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, SyncSender},
    },
    thread::{self, JoinHandle},
    time::Duration,
};

/// 输出队列前的 PCM
/// - 声道交错排列
/// - position 是这一块第一帧的媒体时间
/// - 解码预缓冲可能使它领先于实际听到的声音
/// - 跨回调保存时需自行复制 samples
pub struct MpvPlayerPcmFrame<'a> {
    pub id: MpvPlayerSessionID,
    pub position: Option<Duration>,
    pub sample_rate: u32,
    pub channels: u16,
    pub samples: &'a [f32],
}

// 对应 scripts/mpv/pcm.patch 的公开声明
// 普通 libmpv 不提供这个符号
type PcmCallback = unsafe extern "C" fn(*mut c_void, i64, f64, i32, i32, *const f32, i32);
unsafe extern "C" {
    fn mpv_aira_set_pcm_callback(
        handle: *mut rsmpv::sys::mpv_handle,
        callback: Option<PcmCallback>,
        context: *mut c_void,
    );
}

struct Block {
    id: i64,
    pts: f64,
    rate: u32,
    channels: u16,
    len: usize,
    data: [f32; 2048],
}
unsafe extern "C" fn receive(
    context: *mut c_void,
    id: i64,
    pts: f64,
    rate: i32,
    channels: i32,
    samples: *const f32,
    len: i32,
) {
    // 仍持有 mpv 核心锁。这里不能调用外部代码、等待队列空位或重新进入 mpv。
    // 原生缓冲区仅在本次调用中有效，必须先复制再交给 Rust 工作线程。
    if !(1..=2048).contains(&len) || channels <= 0 || len % channels != 0 || rate <= 0 {
        return;
    }
    let mut block = Block {
        id,
        pts,
        rate: rate as u32,
        channels: channels as u16,
        len: len as usize,
        data: [0.0; 2048],
    };
    // SAFETY: context 指向注册期间地址不变的 Arc，替换和注销在相同的核心锁下完成。
    // C 端传入本次调用内有效的 float 数组，元素个数已经校验。
    let sender = unsafe { &*context.cast::<SyncSender<Block>>() };
    unsafe { std::ptr::copy_nonoverlapping(samples, block.data.as_mut_ptr(), block.len) };
    let _ = sender.try_send(block);
}

struct Tap {
    sender: Arc<SyncSender<Block>>,
    running: Arc<AtomicBool>,
    worker: JoinHandle<()>,
}

#[derive(Default)]
pub(super) struct MpvPlayerPcmRegistry(Mutex<Option<Tap>>);
impl MpvPlayerPcmRegistry {
    pub fn listen(
        &self,
        mpv: &Mpv,
        callback: impl Fn(MpvPlayerPcmFrame<'_>) + Send + 'static,
    ) -> Result<()> {
        // 仅在有订阅者时创建线程和有界缓冲。跟不上时丢弃新块，不积压整首歌。
        let (sender, receiver) = mpsc::sync_channel::<Block>(32);
        let running = Arc::new(AtomicBool::new(true));
        let active = running.clone();
        let worker = thread::Builder::new()
            .name("mpv-pcm".into())
            .spawn(move || {
                while let Ok(block) = receiver.recv() {
                    if !active.load(Ordering::Acquire) {
                        break;
                    }
                    let frame = MpvPlayerPcmFrame {
                        id: MpvPlayerSessionID(block.id),
                        position: Duration::try_from_secs_f64(block.pts).ok(),
                        sample_rate: block.rate,
                        channels: block.channels,
                        samples: &block.data[..block.len],
                    };
                    let _ = catch_unwind(AssertUnwindSafe(|| callback(frame)));
                }
            })
            .map_err(|_| Error::Generic)?;
        self.replace(
            mpv,
            Some(Tap {
                sender: Arc::new(sender),
                running,
                worker,
            }),
        );
        Ok(())
    }

    pub fn clear(&self, mpv: &Mpv) {
        self.replace(mpv, None);
    }

    fn replace(&self, mpv: &Mpv, next: Option<Tap>) {
        let mut current = self.0.lock().unwrap();
        if next.is_none() && current.is_none() {
            return;
        }
        let context = next.as_ref().map_or(std::ptr::null_mut(), |tap| {
            Arc::as_ptr(&tap.sender).cast_mut().cast()
        });
        let callback = next.as_ref().map(|_| receive as PcmCallback);
        // SAFETY: 先同步切换原生回调，再释放旧 sender；直到下一次 replace 或
        // MpvPlayer::drop，新的 sender 始终由 Tap 持有，不把 Rust 闭包暴露给 C。
        unsafe { mpv_aira_set_pcm_callback(mpv.as_raw(), callback, context) };
        let old = std::mem::replace(&mut *current, next);
        drop(current);
        if let Some(old) = old {
            old.running.store(false, Ordering::Release);
            drop(old.sender);
            if old.worker.thread().id() != thread::current().id() {
                let _ = old.worker.join();
            }
        }
    }
}
