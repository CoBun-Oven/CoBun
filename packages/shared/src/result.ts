import { CoBunError } from "./errors.js";

export type Result<T> = { ok: true; value: T } | { ok: false; error: CoBunError };

export const Result = {
  ok<T>(value: T): Result<T> {
    return { ok: true, value };
  },

  fail<T>(error: CoBunError): Result<T> {
    return { ok: false, error };
  },

  fromThrowable<T>(
    fn: () => T,
    mapError: (err: unknown) => CoBunError,
  ): Result<T> {
    try {
      return Result.ok(fn());
    } catch (e) {
      return Result.fail(mapError(e));
    }
  },

  async fromAsyncThrowable<T>(
    fn: () => Promise<T>,
    mapError: (err: unknown) => CoBunError,
  ): Promise<Result<T>> {
    try {
      return Result.ok(await fn());
    } catch (e) {
      return Result.fail(mapError(e));
    }
  },
};
