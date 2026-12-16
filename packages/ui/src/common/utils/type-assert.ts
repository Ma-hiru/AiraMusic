export type AssertResult<Default, Type> = Default extends undefined ? Type | false : Type;

export class TypeAssert {
  static NumberSafe<const D extends Undefinable<number | (() => number)>>(
    n: unknown,
    default_value: D,
    options: {
      max?: number;
      min?: number;
      try_parse?: boolean;
      type?: "int" | "float";
    } = {}
  ): AssertResult<D, number> {
    const { max, min, type, try_parse = false } = options;
    const fail = () => {
      if (!default_value) return false;
      if (typeof default_value === "function") {
        return default_value();
      } else {
        return default_value;
      }
    };
    const check = (n: number) => {
      if (isNaN(n) || !isFinite(n)) return fail();
      if (max !== undefined && n > max) return fail();
      if (min !== undefined && n < min) return fail();
      if (type === "int" && !Number.isInteger(n)) return fail();
      return n;
    };

    if (typeof n === "number") {
      return check(n) as AssertResult<D, number>;
    } else if (typeof n === "string" && try_parse) {
      try {
        let parsed;
        if (type === undefined) {
          parsed = Number(n);
        } else if (type === "int") {
          parsed = parseInt(n, 10);
        } else {
          parsed = parseFloat(n);
        }
        return check(parsed) as AssertResult<D, number>;
      } catch {
        // break
      }
    }

    return fail() as AssertResult<D, number>;
  }

  static Number(
    n: unknown,
    options: {
      max?: number;
      min?: number;
      try_parse?: boolean;
      type?: "int" | "float";
    } = {}
  ): number {
    const safe = TypeAssert.NumberSafe(n, undefined, options);
    if (safe === false) throw new Error(`Invalid number: ${n}`);
    return safe;
  }

  static IsFalsy<T = undefined>(n: unknown): n is Falsy<T> {
    return !n;
  }
}
