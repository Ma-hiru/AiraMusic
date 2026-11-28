import { MainServicesInstance } from "@/types/service";
import { Player, type PlayerConnection } from "@mahiru/player";

type Options = {
  token: string;
  binary: string;
  origin: string;
  dataDir: string;
  ncmPort: number;
  storePort: number;
  storeToken: string;
  onPanicError: (error: Error) => void;
  logger: (level: "debug" | "error", ...message: unknown[]) => void;
};

export default class PlayerService extends MainServicesInstance {
  private readonly player: Player;
  private stopping = false;

  constructor(private readonly options: Options) {
    super({ name: "player", onPanic: options.onPanicError, logger: options.logger });
    this.player = new Player({
      execPath: options.binary,
      token: options.token,
      origins: [options.origin],
      dataDir: options.dataDir,
      ncmUrl: `http://127.0.0.1:${options.ncmPort}/`,
      storeUrl: `http://127.0.0.1:${options.storePort}/`,
      storeToken: options.storeToken,
      logger: (line) => this.logger("debug", line)
    });
    void this.player.ready.then(
      async () => {
        const { code, signal } = await this.player.closed;
        if (!this.stopping) this.panic(new Error(`音频服务意外退出（${code ?? signal}）`));
      },
      () => {}
    );
  }

  get client() {
    return this.player.client;
  }

  get boundPort() {
    return this.player.boundPort;
  }

  override ready() {
    return this.player.ready;
  }

  getRendererConnection(url: string): PlayerConnection {
    const origin = this.options.origin;
    if (new URL(url).origin !== origin) throw new Error("无效的音频服务来源");
    const connection = this.player.connection;
    return origin.startsWith("https:")
      ? { ...connection, endpoint: `${origin.replace("https:", "wss:")}/player/ws` }
      : connection;
  }

  override stop() {
    this.stopping = true;
    return this.player.stop();
  }
}
