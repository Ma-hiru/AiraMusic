import { MainServicesInstance } from "@/types/service";
import { UINative, type UINativeRunOptions, type IPCTransportReceiveData } from "@mahiru/ui-native";

type Options = UINativeRunOptions & {
  onReady?: () => void;
  probeRenderer?: boolean;
  onPanicError: (error: Error) => void;
  logger: NonNullable<UINativeRunOptions["logger"]>;
};

export default class UINativeService extends MainServicesInstance {
  private instance: UINative;
  private starting: Promise<void>;
  private stopping = false;
  private started = false;
  private fallback = false;
  private opening?: Promise<boolean>;

  constructor(private readonly options: Options) {
    super({ name: "ui-native", onPanic: options.onPanicError, logger: options.logger });
    this.instance = UINative.run(options);
    this.starting = this.watch(this.instance, !!options.softwareRendering);
  }

  get usingSoftwareFallback() {
    return this.available && this.fallback;
  }

  private retry(software: boolean, reason: string) {
    // 默认驱动只重试一次。手动关闭强制软件渲染后重新探测，软件进程自身失败不再重启。
    if (this.stopping || software || process.platform !== "linux" || !this.options.probeRenderer)
      return false;
    this.logger("error", reason + "，本次运行改用软件渲染重试");
    this.fallback = true;
    return true;
  }

  private async watch(child: UINative, software: boolean): Promise<void> {
    // spawn 失败（例如文件不存在）不用换驱动。Linux 等真实表面初始化后才接管窗口。
    await child.ready;
    if (this.options.probeRenderer && !(await child.waitForRenderer())) {
      if (this.stopping) return;
      const { code, signal } = await child.closed;
      const reason = `ui-native 渲染检查失败 (${signal ?? code})`;
      if (!this.retry(software, reason)) throw new Error(reason);
      this.instance = UINative.run({ ...this.options, softwareRendering: true });
      return this.watch(this.instance, true);
    }
    if (this.stopping) return;
    this.started = true;
    void child.closed.then(({ code, signal }) => {
      if (this.stopping || !this.started || child !== this.instance) return;
      this.started = false;
      const reason = `ui-native 意外退出 (${signal ?? code})`;
      if (this.retry(software, reason)) void this.replace(true).catch(() => undefined);
      else this.panic(new Error(reason));
    });
    this.options.onReady?.();
  }

  // 首次启动失败由服务管理器处理。运行中重启失败时主动撤销原生接管。
  private replace(software: boolean, stopped?: Promise<void>) {
    this.started = false;
    this.starting = (async () => {
      if (stopped) await stopped;
      if (this.stopping) return;
      this.instance = UINative.run({ ...this.options, softwareRendering: software });
      await this.watch(this.instance, software);
    })().catch((error: Error) => {
      if (!this.stopping) this.panic(error);
      throw error;
    });
    return this.starting;
  }

  restart(software: boolean) {
    if (!this.available) throw new Error("原生进程正在切换或退出");
    this.fallback = false;
    return this.replace(software, this.instance.stop());
  }

  override ready() {
    return this.starting;
  }

  get available() {
    return this.started && !this.stopping && this.instance.running;
  }

  openSpotlight() {
    if (this.opening) return this.opening;
    const child = this.instance;
    this.opening = child
      .openSpotlight()
      .then(async (opened) => {
        // close 同时完成开窗和退出回调。等退出处理决定是否已有新进程接替。
        if (opened || child.running || this.stopping) return opened;
        await this.starting.catch(() => undefined);
        return child !== this.instance && this.available && this.instance.openSpotlight();
      })
      .finally(() => {
        this.opening = undefined;
      });
    return this.opening;
  }

  send(data: IPCTransportReceiveData) {
    return this.instance.send(data);
  }

  override stop() {
    this.stopping = true;
    return this.instance.stop();
  }
}
