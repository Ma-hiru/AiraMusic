import { safeStorage } from "electron";
import { randomBytes } from "node:crypto";
import { Log } from "@/lib/log";
import { LogLevel } from "@mahiru/log";
import { MainRuntime } from "@/lib/runtime";
import { MainPortResolver } from "@/lib/port";
import { MainAgentMcp } from "@/inner/agent/mcp";
import { MainPathResolver } from "@/lib/path-resolver";
import { MainCacheStoreConstants } from "@/constants/store";
import { MainServicesBase, type MainServicesCreator } from "@/lib/service";
import { MainStoreForAgent, MainStoreForConfig } from "@/lib/key-value-store";
import type { MainServicesName } from "@/types/service";
import type { IPCTransportNotifyData } from "@mahiru/ui-native";

import AgentService from "./agent";
import ProxyService from "./proxy";
import StoreService from "./store";
import PlayerService from "./player";
import UINativeService from "./ui-native";
import NeteaseMusicApiService from "./ncm";

export class MainServices extends MainServicesBase {
  private readonly onUINativeReady?: () => void;
  private cachePort?: number;
  private readonly onUINativeNotify?: (data: IPCTransportNotifyData) => void;

  constructor(props: {
    onUINativeReady?: () => void;
    services: readonly MainServicesName[];
    onUINativeNotify?: (data: IPCTransportNotifyData) => void;
    onPanic: NormalFunc<[service: MainServicesName, err: Error]>;
  }) {
    super(props);
    this.onUINativeReady = props.onUINativeReady;
    this.onUINativeNotify = props.onUINativeNotify;
  }

  ports() {
    return this.resolvePort();
  }

  get storePort() {
    return this.getInstance("store") ? this.cachePort : undefined;
  }

  get player() {
    const service = this.getInstance("player");
    return service instanceof PlayerService && service.running ? service : null;
  }

  get uiNative() {
    const service = this.getInstance("ui-native");
    return service instanceof UINativeService && service.available ? service : null;
  }

  get nativeSoftwareRendering() {
    return process.platform === "linux" && MainStoreForConfig.get("nativeSoftwareRendering", false);
  }

  async setNativeSoftwareRendering(value: boolean) {
    if (process.platform !== "linux") return;
    const service = this.getInstance("ui-native");
    if (service instanceof UINativeService && value === this.nativeSoftwareRendering) return;
    // 保存的是用户偏好。即使驱动不可用，也允许用户取消强制软件渲染。
    MainStoreForConfig.set("nativeSoftwareRendering", value);
    if (service instanceof UINativeService && !service.available) {
      await this.startService("ui-native").catch(() => undefined);
    }
    const active = this.uiNative;
    if (active) await active.restart(value);
    else await this.startService("ui-native");
  }

  protected override async resolvePort() {
    const ncm = await MainPortResolver.resolve(
      "ncm",
      MainPortResolver.candidates({
        preferred: MainPortResolver.parse(process.env.NCM_SERVER_PORT),
        gap: 10,
        count: 5
      })
    );
    const proxy = await MainPortResolver.resolve(
      "proxy",
      MainPortResolver.candidates({
        preferred: MainPortResolver.parse(process.env.EXPRESS_SERVER_PORT),
        gap: 10,
        count: 5
      })
    );
    const store = await MainPortResolver.resolve(
      "store",
      MainPortResolver.candidates({
        preferred: MainPortResolver.parse(process.env.GO_SERVER_PORT),
        gap: 10,
        count: 5
      })
    );
    // 音频服务候选端口耗尽时交给系统选择空闲端口。传 0 时由 Rust
    // 绑定随机端口，连接必须从 player.getConnection() 读取实际握手结果。
    const player = await MainPortResolver.resolve(
      "player",
      MainPortResolver.candidates({
        preferred: Number(process.env.PLAYER_SERVER_PORT),
        gap: 10,
        count: 5
      })
    ).catch(() => 0);
    return { ncm, store, proxy, player, agent: 0, "ui-native": 0 };
  }

  protected override readonly creators: Record<MainServicesName, MainServicesCreator> = {
    player: ({ player }) => {
      const instance: PlayerService = new PlayerService({
        port: player,
        execPath: MainPathResolver.playerBinaryPath,
        key: MainRuntime.playerAccessKey,
        observerKey: MainRuntime.playerObserverKey,
        onPanicError: (error) => this.serviceExited(instance, error),
        logger: (level, message) => this.logger("player", level, message)
      });
      return instance;
    },
    "ui-native": () => {
      const instance: UINativeService = new UINativeService({
        execPath: MainPathResolver.uiNativeBinaryPath,
        probeRenderer: process.platform === "linux",
        softwareRendering: this.nativeSoftwareRendering,
        onReady: this.onUINativeReady,
        dataDir: MainPathResolver.uiNativeDataDir,
        // 可选服务启动时会再次探测空闲端口，必须沿用正在运行的 store 的实际端口。
        cache: this.cachePort
          ? { port: this.cachePort, token: MainRuntime.storeAccessToken }
          : undefined,
        onNotify: (data) => this.onUINativeNotify?.(data),
        onPanicError: (error) => this.serviceExited(instance, error),
        logger: (level, message) => this.logger("ui-native", level, message)
      });
      return instance;
    },
    agent: ({ agent }) => {
      const endpoint = MainAgentMcp.endpoint;
      if (!endpoint) throw new Error("MCP 尚未就绪，无法启动 Agent 服务");

      const AgentStoreSecretKey = "agentStoreSecret";
      /** 返回稳定的 Rust Agent 存储密钥；持久层中只保存系统安全存储密文 */
      const getAgentStoreSecret = (): string => {
        if (!safeStorage.isEncryptionAvailable()) {
          throw new Error("系统安全存储不可用，无法启动 Agent 加密存储");
        }

        const encrypted = MainStoreForAgent.get(AgentStoreSecretKey);
        if (encrypted) {
          const secret = safeStorage.decryptString(Buffer.from(encrypted, "base64"));
          if (!secret) throw new Error("Agent 加密存储密钥为空");
          return secret;
        }

        const secret = randomBytes(32).toString("base64url");
        const ciphertext = safeStorage.encryptString(secret).toString("base64");
        MainStoreForAgent.set(AgentStoreSecretKey, ciphertext);
        return secret;
      };

      return new AgentService({
        port: agent,
        mcpUrl: endpoint.url,
        execPath: MainPathResolver.agentBinaryPath,
        dataDir: MainPathResolver.agentDataDir,
        controlToken: MainRuntime.agentControlToken,
        mcpToken: MainRuntime.agentMcpToken,
        storeSecret: getAgentStoreSecret(),
        logLevel: Log.EnvLevel,
        onPanicError: (e) => this.panic("agent", e),
        logger: (l, ...m) => this.logger("agent", l, ...m)
      });
    },
    proxy: ({ ncm, proxy, store }) => {
      return new ProxyService({
        onPanicError: (e) => this.panic("proxy", e),
        logger: (l, ...m) => this.logger("proxy", l, ...m),
        port: proxy,
        ncmPort: ncm,
        storePort: store
      });
    },
    ncm: (ports) => {
      return new NeteaseMusicApiService({
        onPanicError: (e) => this.panic("ncm", e),
        logger: (l, ...m) => this.logger("ncm", l, ...m),
        port: ports.ncm
      });
    },
    store: (ports) => {
      this.cachePort = ports.store;
      const { ttl, path, capacity } = MainStoreForConfig.get(
        "cache",
        MainCacheStoreConstants.DEFAULT_CONFIG
      );

      let indexKey = MainStoreForConfig.get("cacheIndexKey");
      if (!indexKey) {
        indexKey = crypto.randomUUID();
        MainStoreForConfig.set("cacheIndexKey", indexKey);
      }
      if (MainRuntime.isDev) {
        this.logger("store", "debug", "cacheIndexKey: " + indexKey);
      }

      return new StoreService({
        ttl,
        capacity,
        indexKey,
        storePath: path,
        port: ports.store,
        path: MainPathResolver.storeServerBinaryPath,
        token: MainRuntime.storeAccessToken,
        enableConsole: Log.EnvLevel <= LogLevel.DEBUG,
        onPanicError: (e) => this.panic("store", e),
        logger: (l, ...m) => this.logger("store", l, ...m)
      });
    }
  };
}
