import { Log } from "@/common/lib/log";
import { TypeAssert } from "@/common/utils/type-assert";

type DoOnceResult<R> =
  | { do: true; result: Awaited<R> }
  | { do: false; reason: "already done" }
  | { do: false; error: unknown; reason: "error" };

type DoAfterResult<R> =
  | { do: true; result: Awaited<R> }
  | { do: false; reason: "too early" }
  | { do: false; error: unknown; reason: "error" };

export class Do {
  private static readonly do_once_record = new Set<string>();
  /** 一个 id 只会执行一次 */
  static async once<R>(id: string, fn: () => R): Promise<DoOnceResult<R>> {
    if (Do.do_once_record.has(id)) return { do: false, reason: "already done" };
    try {
      return { do: true, result: await fn() };
    } catch (error) {
      return { do: false, reason: "error", error };
    } finally {
      Do.do_once_record.add(id);
    }
  }
  static clear_once(id: string) {
    return Do.do_once_record.delete(id);
  }

  private static readonly do_after_record = new Map<
    string,
    { next_time: number; retry_times: number }
  >();
  /** 一个 id 只会在固定时间之后才能执行(默认第一次会执行) */
  static async after<R>(
    id: string,
    fn: () => R,
    options: {
      gap_ms: number;
      first_exec?: boolean;
      exponential_backoff?: boolean;
      exponential_backoff_max_times?: number;
    }
  ): Promise<DoAfterResult<R>> {
    const {
      gap_ms,
      first_exec = true,
      exponential_backoff = false,
      exponential_backoff_max_times = 5
    } = options;
    try {
      TypeAssert.Number(gap_ms, { type: "int", min: 0 });
      TypeAssert.Number(exponential_backoff_max_times, { type: "int", min: 0 });
    } catch (error) {
      return { do: false, reason: "error", error };
    }

    const record = Do.do_after_record.get(id);
    const exec = async (
      fn: () => Promise<DoAfterResult<R>>,
      retry_times: number
    ): Promise<DoAfterResult<R>> => {
      let encounter_error = false;
      try {
        return await fn();
      } catch (error) {
        encounter_error = true;
        Log.error("Do.after", `[${id}] error: ${error}`);
        return { do: false, reason: "error", error };
      } finally {
        let next_gap = gap_ms;
        let next_retry_times = retry_times;
        if (encounter_error && exponential_backoff) {
          next_retry_times++;
          next_gap = Math.min(
            gap_ms * 2 ** retry_times,
            gap_ms * 2 ** exponential_backoff_max_times
          );
          Log.error(
            "Do.after",
            `[${id}] exponential backoff next_gap: ${next_gap}, retry_times: ${retry_times}`
          );
        }
        Do.do_after_record.set(id, {
          next_time: Date.now() + next_gap,
          retry_times: next_retry_times
        });
      }
    };

    return exec(async () => {
      if (record === undefined) {
        if (first_exec) {
          Log.info("Do.after", `[${id}] first exec`);
          return { do: true, result: await fn() };
        }
        Log.info("Do.after", `[${id}] waiting for next time`);
        return { do: false, reason: "too early" };
      } else {
        if (Date.now() < record.next_time) return { do: false, reason: "too early" };
        return { do: true, result: await fn() };
      }
    }, record?.retry_times ?? 0);
  }
  static clear_after(id: string) {
    return Do.do_after_record.delete(id);
  }

  private static readonly do_interval_record = new Map<string, ReturnType<typeof setInterval>>();
  /** 一个 id 只会在固定时间之后才能循环执行(默认第一次会执行) */
  static interval<R>(
    id: string,
    fn: () => R,
    options: {
      gap_ms: number;
      first_exec?: boolean;
      exponential_backoff?: boolean;
      exponential_backoff_max_times?: number;
    },
    cb?: (res: DoAfterResult<R>) => void
  ) {
    const exec = () => {
      Do.after(id + "_interval", fn, options).then(cb);
    };
    window.queueMicrotask(exec);
    const timer = setInterval(exec, options.gap_ms);
    Do.do_interval_record.set(id, timer);
    return timer;
  }
  static clear_interval(id: string) {
    clearInterval(Do.do_interval_record.get(id));
    Do.clear_after(id + "_interval");
    return Do.do_interval_record.delete(id);
  }
}
