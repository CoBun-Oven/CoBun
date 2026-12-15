/** An index operation shared by callers with independently cancellable waits. */
export interface SharedIndexTask<T> {
  readonly signal: AbortSignal;
  readonly result: Promise<T>;
  wait(signal: AbortSignal | undefined, onCancelled: () => T): Promise<T>;
}

/** Only the last departing waiter cancels the underlying work. */
export function startSharedIndexTask<T>(
  run: (signal: AbortSignal) => Promise<T>,
): SharedIndexTask<T> {
  const controller = new AbortController();
  const result = run(controller.signal);
  let cancellableWaiters = 0;
  let hasPermanentWaiter = false;
  return {
    signal: controller.signal,
    result,
    wait(signal, onCancelled) {
      if (!signal) {
        hasPermanentWaiter = true;
        return result;
      }
      cancellableWaiters++;
      return new Promise<T>((resolve, reject) => {
        let attached = true;
        const detach = () => {
          if (!attached) return false;
          attached = false;
          cancellableWaiters--;
          signal.removeEventListener("abort", abort);
          return true;
        };
        const abort = () => {
          if (!detach()) return;
          if (cancellableWaiters === 0 && !hasPermanentWaiter) controller.abort();
          try {
            resolve(onCancelled());
          } catch (error) {
            reject(error);
          }
        };
        result.then(value => {
          if (detach()) resolve(value);
        }, error => {
          if (detach()) reject(error);
        });
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      });
    },
  };
}
