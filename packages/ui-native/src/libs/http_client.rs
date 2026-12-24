use futures::{TryStreamExt, future::BoxFuture};
use gpui::http_client::{
    AsyncBody, HttpClient, Inner, RedirectPolicy, Request, RequestTimeout, Response, Url,
    http::HeaderValue,
};
use http_body_util::BodyExt;
use reqwest::{Body, Client, redirect::Policy};
use std::time::Duration;
use tokio::runtime::{Builder, Runtime};
use tokio_util::context::RuntimeExt;

/// GPUI 使用自己的执行器，reqwest 的连接和计时器由共享的 Tokio 运行时驱动。
pub struct ReqwestClient {
    direct: Client,
    follow: Client,
    runtime: Runtime,
    covers: std::sync::Arc<super::covers::Covers>,
}

impl ReqwestClient {
    pub fn new() -> anyhow::Result<Self> {
        let runtime = Builder::new_multi_thread()
            .worker_threads(1)
            .enable_all()
            .build()?;
        Ok(Self {
            covers: super::covers::Covers::new(&runtime)?,
            direct: Self::build(Policy::none())?,
            follow: Self::build(Policy::default())?,
            runtime,
        })
    }

    fn build(policy: Policy) -> reqwest::Result<Client> {
        Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .timeout(Duration::from_secs(15))
            .redirect(policy)
            .build()
    }

    fn request_body(body: AsyncBody) -> Body {
        match body.0 {
            Inner::Empty => Body::default(),
            // 内存请求体保留可重放能力，307/308 跳转时 reqwest 可以重发。
            Inner::Bytes(cursor) => {
                let offset = cursor.position() as usize;
                let bytes = cursor.into_inner();
                bytes.slice(offset.min(bytes.len())..).into()
            }
            Inner::AsyncReader(_) => Body::wrap(body),
        }
    }
}

impl HttpClient for ReqwestClient {
    fn user_agent(&self) -> Option<&HeaderValue> {
        None
    }

    fn proxy(&self) -> Option<&Url> {
        None
    }

    fn send(
        &self,
        request: Request<AsyncBody>,
    ) -> BoxFuture<'static, anyhow::Result<Response<AsyncBody>>> {
        // reqwest 在客户端级别配置重定向，常用的两种策略各自复用连接池。
        let client = match request.extensions().get::<RedirectPolicy>() {
            Some(RedirectPolicy::FollowAll) => Ok(self.follow.clone()),
            Some(RedirectPolicy::FollowLimit(n)) if *n > 0 => {
                Self::build(Policy::limited(*n as usize))
            }
            _ => Ok(self.direct.clone()),
        };
        // 由 GPUI 驱动请求，丢弃 future 时不会留下独立运行的网络任务。
        let covers = self.covers.clone();
        Box::pin(self.runtime.wrap(async move {
            let timeout = request.extensions().get::<RequestTimeout>().copied();
            let mut req = reqwest::Request::try_from(request.map(Self::request_body))?;
            if let Some(RequestTimeout(duration)) = timeout {
                *req.timeout_mut() = Some(duration);
            }
            let response: Response<Body> = if req.url().host_str() == Some("aira-cover.invalid") {
                covers.load(req.url(), client?).await?
            } else {
                client?.execute(req).await?
            }
            .into();
            Ok(response.map(|body| {
                AsyncBody::from_reader(
                    body.into_data_stream()
                        .map_err(std::io::Error::other)
                        .into_async_read(),
                )
            }))
        }))
    }
}
