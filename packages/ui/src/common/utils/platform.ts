import { RendererDevice } from "@/common/lib/device";

const PLATFORM = await RendererDevice.platform;

export function platform_method(
  p: NodeJS.Platform,
  replace: unknown | ((...args: any[]) => unknown)
) {
  return function <This, Args extends unknown[], Return>(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _value: (this: This, ...args: Args) => Return,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _context: ClassMethodDecoratorContext<This, (this: This, ...args: Args) => Return>
  ): void | ((this: This, ...args: Args) => Return) {
    if (PLATFORM === p) return;
    return function (this: This, ...args: Args): Return {
      return typeof replace === "function" ? replace.apply(this, args) : (replace as Return);
    };
  };
}

export function platform_setter<T, V>(p: NodeJS.Platform, replace?: (this: T, value: V) => void) {
  return function <This, Value>(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _value: (this: This, value: Value) => void,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _context: ClassSetterDecoratorContext<This, Value>
  ): void | ((this: This, value: Value) => void) {
    if (PLATFORM === p) return;
    return function (this: This, value: Value): void {
      replace?.call(this as any, value as any);
    };
  };
}

export function platform_getter(
  p: NodeJS.Platform,
  replace: unknown | ((this: unknown) => unknown)
) {
  return function <This, Value>(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _value: (this: This) => Value,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _context: ClassGetterDecoratorContext<This, Value>
  ): void | ((this: This) => Value) {
    if (PLATFORM === p) return;
    return function (this: This): Value {
      if (typeof replace === "function") return replace.call(this);
      return replace as Value;
    };
  };
}

export function platform_field<T>(p: NodeJS.Platform, replace: T | ((initial: T) => T)) {
  return function <This, Value>(
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _value: undefined,
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    _context: ClassFieldDecoratorContext<This, Value>
  ): void | ((initialValue: Value) => Value) {
    if (PLATFORM === p) return;
    return function (initialValue: Value): Value {
      return (
        typeof replace === "function" ? (replace as (v: Value) => Value)(initialValue) : replace
      ) as Value;
    };
  };
}

interface platform_when {
  <R>(p: NodeJS.Platform, executor: () => R): Nullable<R>;
  <R>(p: NodeJS.Platform, executor: () => R, default_value: () => R): R;
}

export const platform_when = (<R>(
  p: NodeJS.Platform,
  executor: () => R,
  default_value?: () => R
): Nullable<R> => {
  if (PLATFORM === p) return executor();
  return default_value?.() ?? null;
}) as platform_when;

export function platform(p: NodeJS.Platform): boolean {
  return PLATFORM === p;
}
