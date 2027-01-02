import { MainServicesInstance } from "@/types/service";
import { Player, type ClientRole, type PlayerRunOptions } from "@mahiru/player";

type Options = PlayerRunOptions & {
  onPanicError: (error: Error) => void;
  logger: NonNullable<PlayerRunOptions["logger"]>;
};

export default class PlayerService extends MainServicesInstance {
  private readonly instance: Player;
  private readonly starting: Promise<void>;
  private stopping?: Promise<void>;

  constructor(options: Options) {
    super({ name: "player", onPanic: options.onPanicError, logger: options.logger });
    const started = performance.now();
    const instance = Player.run(options);
    this.instance = instance;
    this.starting = instance.ready.then(() => {
      this.logger("debug", `Player 就绪，耗时 ${Math.round(performance.now() - started)} ms`);
      // 就绪前退出由 MainServicesBase 统一上报。只有成功握手后才监听运行期异常，
      // 否则同一次启动失败会同时触发 ready 拒绝和进程退出两次 panic。
      void instance.closed.then(({ code, signal }) => {
        if (!this.stopping) this.panic(new Error(`Player 服务意外退出 (${signal ?? code})`));
      });
    });
  }

  get running() {
    return !this.stopping && this.instance.running;
  }

  getCredentials(role: ClientRole) {
    if (!this.running) throw new Error("Player 服务未运行");
    return this.instance.getCredentials(role);
  }

  getConnection(role?: ClientRole) {
    if (!this.running) throw new Error("Player 服务未运行");
    return this.instance.getConnection(role);
  }

  override ready() {
    return this.starting;
  }

  override stop() {
    if (this.stopping) return this.stopping;
    this.stopping = this.instance.stop().catch((error: unknown) => {
      this.stopping = undefined;
      throw error;
    });
    return this.stopping;
  }
}
