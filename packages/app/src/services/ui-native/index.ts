import { MainServicesInstance } from "@/types/service";
import { UINative, type UINativeRunOptions, type IPCTransportReceiveData } from "@mahiru/ui-native";

export default class UINativeService extends MainServicesInstance {
  private readonly instance: UINative;
  private readonly starting: Promise<void>;
  private stopping = false;

  constructor(
    options: UINativeRunOptions & {
      onPanicError: (error: Error) => void;
      logger: NonNullable<UINativeRunOptions["logger"]>;
    }
  ) {
    super({ name: "ui-native", onPanic: options.onPanicError, logger: options.logger });
    this.instance = UINative.run(options);
    this.starting = this.instance.ready.then(() => {
      void this.instance.closed.then(({ code, signal }) => {
        if (!this.stopping) this.panic(new Error(`ui-native 意外退出 (${signal ?? code})`));
      });
    });
  }

  override ready() {
    return this.starting;
  }

  send(data: IPCTransportReceiveData) {
    return this.instance.send(data);
  }

  override stop() {
    this.stopping = true;
    return this.instance.stop();
  }
}
