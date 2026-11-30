type DelayPromise<R> = Promise<R> & { timeout: number; cancel: NormalFunc };

export function delay<R = void>(ms: number, cb?: () => R): DelayPromise<R> {
  const { reject, promise, resolve } = Promise.withResolvers<R>();
  const delayPromise = promise as DelayPromise<R>;
  const timer = setTimeout(() => resolve(cb?.() as R), ms);

  delayPromise.timeout = ms;
  delayPromise.cancel = () => {
    reject(new Error("delay canceled"));
    clearTimeout(timer);
  };

  return delayPromise;
}
