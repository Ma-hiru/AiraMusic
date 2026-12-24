use crate::ipc::model::{
    IPCHandler, IPCTransport, IPCTransportNotifyData, IPCTransportReceiveData,
};
use gpui::Global;
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::ops::Deref;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;

type InnerCallback = Arc<Mutex<HashMap<u64, Box<dyn Fn(String) + Send + 'static>>>>;

pub struct IPCWithStdIO {
    inner_count: u64,
    inner_callback: InnerCallback,
}
impl IPCWithStdIO {
    pub fn new() -> Self {
        Self {
            inner_count: 0,
            inner_callback: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn write_a_line(&mut self, mut data: String) -> anyhow::Result<()> {
        data.push('\n');
        std::io::stdout().write_all(data.as_bytes())?;
        std::io::stdout().flush()?;
        Ok(())
    }

    fn receive_a_line(&mut self, cb: Box<dyn Fn(String) + Send + 'static>) -> u64 {
        self.inner_count = self.inner_count.wrapping_add(1);
        self.inner_callback
            .lock()
            .unwrap()
            .insert(self.inner_count, cb);
        // 父进程可能已经写入首曲，先注册再开始读管道。
        if self.inner_count == 1 {
            Self::listen_stdin(Arc::clone(&self.inner_callback));
        }
        self.inner_count
    }

    fn remove_callback(&mut self, id: u64) {
        self.inner_callback.lock().unwrap().remove(&id);
    }

    fn listen_stdin(callbacks: InnerCallback) -> JoinHandle<()> {
        std::thread::spawn(move || {
            for line in std::io::stdin().lock().lines() {
                match line {
                    Ok(line) => {
                        for cb in callbacks.lock().unwrap().values() {
                            cb(line.clone());
                        }
                    }
                    Err(err) => {
                        tracing::error!("read stdin error: {:?}", err);
                        break;
                    }
                }
            }
            // stdin 关闭时释放回调持有的 sender，让 MainView 结束接收循环。
            callbacks.lock().unwrap().clear();
        })
    }
}
impl Global for IPCWithStdIO {}
impl Default for IPCWithStdIO {
    fn default() -> Self {
        Self::new()
    }
}
#[async_trait::async_trait]
impl IPCTransport for IPCWithStdIO {
    fn notify(&mut self, data: IPCTransportNotifyData) -> anyhow::Result<()> {
        self.write_a_line(serde_json::to_string(&data)?)
    }

    fn receive(&mut self, cb: IPCHandler<IPCTransportReceiveData>) -> u64 {
        self.receive_a_line(Box::new(move |line| {
            serde_json::from_str::<IPCTransportReceiveData>(&line)
                .map(cb.deref())
                .map_err(|err| tracing::error!("parse stdin error: {:?}", err))
                .ok();
        }))
    }

    fn remove_callback(&mut self, id: u64) {
        self.remove_callback(id);
    }
}
