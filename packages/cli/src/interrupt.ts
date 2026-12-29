const handledSignals = ["SIGINT", "SIGTERM"] as const;

/**
 * The time after a signal, in milliseconds, in which the same signal is
 * ignored if it arrives again.
 */
export const REPEATED_SIGNAL_WINDOW = 1_000;

export type InterruptOptions = {
  proc?: Pick<NodeJS.Process, "on" | "off" | "kill" | "pid">;
  now?: () => number;
  /** Runs before the process exits because of a signal. */
  beforeExit?: () => void;
};

/** The abort reason of the signal that `runInterruptibly` passes to `fn`. */
export class InterruptedError extends Error {
  constructor(readonly signal: NodeJS.Signals) {
    super(`Stopped by ${signal}`);
    this.name = "InterruptedError";
  }
}

/**
 * Runs `fn` with an abort signal, which SIGINT or SIGTERM aborts. `deployApp`
 * and `destroyApp` release the deployment hold when it aborts, and then
 * reject. When `fn` settles after the abort, the process signal is raised
 * again without a handler, so the process exits as it would without one. The
 * execution that `fn` started may still be running, and stops with the
 * process.
 *
 * Another signal before `fn` settles, such as one while the hold is being
 * released, exits at once, and the lease then expires as after a crash. The
 * same signal within `REPEATED_SIGNAL_WINDOW` of the first is ignored
 * instead, because one Ctrl-C can arrive twice: once from the terminal, and
 * once from a parent process that forwards it. Under `watch`, the parent is
 * the watch process, which forwards every signal to its deploy child. Under
 * an npm or pnpm script, it is the package manager, which forwards the
 * signal to the script.
 */
export async function runInterruptibly<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  { proc = process, now = Date.now, beforeExit }: InterruptOptions = {},
): Promise<T> {
  const controller = new AbortController();
  let first: { signal: NodeJS.Signals; at: number } | undefined;
  let exited = false;

  const stopHandling = () => {
    for (const signal of handledSignals) proc.off(signal, onSignal);
  };
  const exit = (signal: NodeJS.Signals) => {
    if (exited) return;
    exited = true;
    stopHandling();
    beforeExit?.();
    proc.kill(proc.pid, signal);
  };
  function onSignal(signal: NodeJS.Signals) {
    if (!first) {
      first = { signal, at: now() };
      controller.abort(new InterruptedError(signal));
      return;
    }
    if (signal === first.signal && now() - first.at < REPEATED_SIGNAL_WINDOW) {
      return;
    }
    exit(signal);
  }
  for (const signal of handledSignals) proc.on(signal, onSignal);

  try {
    return await fn(controller.signal);
  } finally {
    if (first) exit(first.signal);
    else stopHandling();
  }
}
