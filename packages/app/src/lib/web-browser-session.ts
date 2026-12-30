import { session, type WebContents } from "electron";

import { createPublicWebProxy } from "./web-safe-proxy";
import { canRequestPublicWebURL } from "./web-url-safety";

/** 仅网页工具使用，网络策略和站点存储都不接触应用 defaultSession。 */
export class WebBrowserSession {
  readonly session = session.fromPartition(`aira-agent-web-${crypto.randomUUID()}`, {
    cache: false
  });
  readonly ready: Promise<void>;
  private proxy?: Awaited<ReturnType<typeof createPublicWebProxy>>;
  private stopping?: Promise<void>;

  constructor() {
    const ses = this.session;
    ses.setPermissionCheckHandler(() => false);
    ses.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    ses.on("will-download", (event) => event.preventDefault());
    ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
      callback({ cancel: Boolean(this.stopping) || !canRequestPublicWebURL(details.url) });
    });
    this.ready = this.initialize();
    // 页面可能在首个操作入队前关闭；初始化失败仍由 ready 传给调用方。
    void this.ready.catch(() => undefined);
  }

  private async initialize() {
    const proxy = await createPublicWebProxy();
    this.proxy = proxy;
    try {
      await this.session.setProxy({
        mode: "fixed_servers",
        proxyRules: proxy.url,
        proxyBypassRules: "<-loopback>"
      });
    } catch (error) {
      await proxy.close();
      throw error;
    }
  }

  close(): Promise<void> {
    this.stopping ??= this.ready
      .catch(() => undefined)
      .then(async () => {
        await Promise.allSettled([
          this.session.closeAllConnections(),
          this.session.clearStorageData(),
          this.proxy?.close()
        ]);
      });
    return this.stopping;
  }

  static protectWebContents(contents: WebContents) {
    contents.setAudioMuted(true);
    contents.setWebRTCIPHandlingPolicy("disable_non_proxied_udp");
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-prevent-unload", (event) => event.preventDefault());
    const guard = (event: Electron.Event, target: string) => {
      if (!canRequestPublicWebURL(target)) event.preventDefault();
    };
    contents.on("will-frame-navigate", (details) => guard(details, details.url));
    contents.on("will-redirect", (details) => guard(details, details.url));
  }
}
