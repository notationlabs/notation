import { AsyncLocalStorage } from "node:async_hooks";

/** The message of every error that a simulated crash throws. */
export const PROCESS_CRASH = "simulated process crash";

type Process = { stopped: boolean };

/**
 * Simulates the crash of a whole process, for tests that deliver a durable
 * execution in one process, crash it, and deliver it again.
 *
 * `run` runs a delivery as one process. `wrap` gives a client of the durable
 * runtime, such as its journal, effects or stores, that throws
 * `PROCESS_CRASH` in a process that has crashed. `crash` stops the process
 * that calls it.
 *
 * A crash stops every branch of the delivery, not only the branch that
 * crashed: a branch that runs at the same time can record nothing more, and
 * a call that it made before the crash and that returns after it fails. A
 * provider call in flight still finishes, as it does at a real provider, but
 * its outcome is never recorded. The clients are shared by the processes, so
 * the next delivery uses them as normal while a crashed delivery's branches
 * are still running.
 */
export function createProcessCrash() {
  const current = new AsyncLocalStorage<Process>();
  const stopped = () => current.getStore()?.stopped === true;
  const fail = () => new Error(PROCESS_CRASH);

  function guard(result: unknown): unknown {
    if (result instanceof Promise) {
      return result.then(
        (value) => {
          if (stopped()) throw fail();
          return guard(value);
        },
        (error) => {
          if (stopped()) throw fail();
          throw error;
        },
      );
    }
    // A client may hand out an object whose methods call back into it, as
    // `StoreClient.store` does. Those methods bind the unwrapped client, so
    // the object is wrapped as well.
    if (
      result !== null &&
      typeof result === "object" &&
      Object.getPrototypeOf(result) === Object.prototype &&
      Object.values(result).some((value) => typeof value === "function")
    ) {
      return wrap(result);
    }
    return result;
  }

  function wrap<T extends object>(client: T): T {
    return new Proxy(client, {
      get(target, key) {
        const value = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          if (stopped()) throw fail();
          return guard(value.apply(target, args));
        };
      },
    });
  }

  return {
    wrap,
    /** Runs `delivery` as a new process. */
    run<T>(delivery: () => Promise<T>): Promise<T> {
      return current.run({ stopped: false }, delivery);
    },
    /**
     * Stops the process that calls it, and returns the error to throw. Outside
     * a process, it returns the error and stops nothing.
     */
    crash(): Error {
      const process = current.getStore();
      if (process) process.stopped = true;
      return fail();
    },
  };
}

export type ProcessCrash = ReturnType<typeof createProcessCrash>;
