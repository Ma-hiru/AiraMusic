use gpui::http_client::Url;
use reqwest::{Client, Response};
use serde::Deserialize;
use std::{collections::BTreeMap, time::Duration};
use tokio::{
    runtime::Runtime,
    sync::{mpsc, oneshot},
    time::{sleep, timeout},
};

const MAX_ITEMS: usize = 15;
const GAP: Duration = Duration::from_millis(20);
type Waiter = oneshot::Sender<bool>;
type Item = (String, Url, Waiter);
type Batch = BTreeMap<String, (Url, Vec<Waiter>)>;

pub(super) struct CoverBatch(mpsc::Sender<Item>);

impl CoverBatch {
    pub fn new(runtime: &Runtime, client: Client, port: u16, token: &str) -> anyhow::Result<Self> {
        // Go 会转发下载请求头给 CDN。鉴权只放在回环地址的 query 中，错误不打印 URL。
        let mut endpoint = Url::parse(&format!("http://127.0.0.1:{port}/api/check/store"))?;
        endpoint.query_pairs_mut().append_pair("key", token);
        let (tx, mut rx) = mpsc::channel::<Item>(64);
        runtime.spawn(async move {
            while let Some(first) = rx.recv().await {
                let mut items = vec![first];
                // 与 CacheStoreForCheck 相同，连续 20ms 无新增或满 15 项即提交。
                while items.len() < MAX_ITEMS {
                    let Ok(Some(item)) = timeout(GAP, rx.recv()).await else {
                        break;
                    };
                    items.push(item);
                }
                let batch = collect(items);
                if !batch.is_empty() {
                    // 先前一批等待下载时仍可合并新请求，当前歌曲不必等整批超时。
                    tokio::spawn(resolve(client.clone(), endpoint.clone(), batch));
                }
            }
        });
        Ok(Self(tx))
    }
    pub async fn wait(&self, id: String, url: Url) -> anyhow::Result<()> {
        let (tx, rx) = oneshot::channel();
        self.0
            .send((id, url, tx))
            .await
            .map_err(|_| anyhow::anyhow!("cover batch closed"))?;
        anyhow::ensure!(rx.await?, "cover cache timeout");
        Ok(())
    }
}

fn collect(items: Vec<Item>) -> Batch {
    let mut batch = Batch::new();
    for (id, url, tx) in items {
        if !tx.is_closed() {
            batch
                .entry(id)
                .or_insert_with(|| (url, Vec::new()))
                .1
                .push(tx);
        }
    }
    batch
}

#[derive(Deserialize)]
struct ResultSet {
    code: u16,
    data: Vec<Hit>,
}
#[derive(Deserialize)]
struct Hit {
    ok: bool,
}

async fn check(
    client: &Client,
    endpoint: &Url,
    batch: &Batch,
    store: bool,
) -> anyhow::Result<Vec<Hit>> {
    let items: Vec<_> = batch
        .iter()
        .map(|(id, (url, _))| {
            if store {
                serde_json::json!({"id":id,"category":1,"url":url.as_str()})
            } else {
                serde_json::json!({"id":id})
            }
        })
        .collect();
    let bytes = client
        .post(endpoint.clone())
        .header("Content-Type", "application/json")
        .body(serde_json::json!({"method":"GET","items":items}).to_string())
        .send()
        .await
        .and_then(Response::error_for_status)
        .map_err(reqwest::Error::without_url)?
        .bytes()
        .await
        .map_err(reqwest::Error::without_url)?;
    let result: ResultSet = serde_json::from_slice(&bytes)?;
    anyhow::ensure!(
        result.code == 200 && result.data.len() == batch.len(),
        "invalid cache result"
    );
    Ok(result.data)
}

async fn resolve(client: Client, mut endpoint: Url, mut batch: Batch) {
    // Go 按请求顺序返回命中状态。命中项立即唤醒；未命中项已排队下载，
    // 只对这些 ID 进行批量只读检查，不反复发起下载或对每张图轮询 /read。
    for delay in [0, 100, 180, 300, 500, 900, 1400, 2200] {
        if delay > 0 {
            sleep(Duration::from_millis(delay)).await;
            endpoint.set_path("/api/check/readonly");
        }
        batch.retain(|_, (_, waiters)| waiters.iter().any(|w| !w.is_closed()));
        if batch.is_empty() {
            return;
        }
        let hits = match check(&client, &endpoint, &batch, delay == 0).await {
            Ok(hits) => hits,
            Err(e) => {
                tracing::warn!("cover cache check: {e}");
                break;
            }
        };
        let mut hits = hits.into_iter();
        batch.retain(|_, (_, waiters)| {
            if !hits.next().is_some_and(|hit| hit.ok) {
                return true;
            }
            for waiter in waiters.drain(..) {
                let _ = waiter.send(true);
            }
            false
        });
        if batch.is_empty() {
            return;
        }
    }
    for (_, waiters) in batch.into_values() {
        for waiter in waiters {
            let _ = waiter.send(false);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn dedup_and_skip_cancelled() {
        let url = Url::parse("https://p1.music.126.net/c.jpg").unwrap();
        let (a, _rx1) = oneshot::channel();
        let (b, _rx2) = oneshot::channel();
        let (c, rx3) = oneshot::channel();
        drop(rx3);
        let merged = collect(vec![
            ("a".into(), url.clone(), a),
            ("a".into(), url.clone(), b),
            ("c".into(), url, c),
        ]);
        assert_eq!(merged.len(), 1);
        assert_eq!(merged["a"].1.len(), 2);
    }
}
