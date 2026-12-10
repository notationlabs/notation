import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import {
  InterruptedError,
  REPEATED_SIGNAL_WINDOW,
  runInterruptibly,
} from "../src/interrupt";

function fakeProcess() {
  return Object.assign(new EventEmitter(), { pid: 42, kill: vi.fn() });
}

/**
 * A run that, as deployApp does, releases the hold when its signal aborts,
 * and then rejects with the signal's reason. The release waits for
 * `finishRelease`.
 */
function releasingRun() {
  let finishRelease!: () => void;
  const released = new Promise<void>((resolve) => (finishRelease = resolve));
  const releases = vi.fn();
  const run = (signal: AbortSignal) =>
    new Promise<never>((_resolve, reject) => {
      signal.addEventListener("abort", () => {
        releases();
        void released.then(() => reject(signal.reason));
      });
    });
  return { run, releases, finishRelease };
}

describe("runInterruptibly", () => {
  it("aborts on SIGINT, and re-raises the signal once the run has released the hold", async () => {
    const proc = fakeProcess();
    const { run, releases, finishRelease } = releasingRun();

    const running = runInterruptibly(run, { proc: proc as any });
    proc.emit("SIGINT", "SIGINT");
    expect(releases).toHaveBeenCalledOnce();
    expect(proc.kill).not.toHaveBeenCalled();

    finishRelease();
    const error = await running.catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InterruptedError);
    expect(proc.kill).toHaveBeenCalledExactlyOnceWith(42, "SIGINT");
    expect(proc.listenerCount("SIGINT")).toBe(0);
    expect(proc.listenerCount("SIGTERM")).toBe(0);
  });

  it("ignores the same signal again soon after, as watch forwards the terminal's SIGINT", async () => {
    const proc = fakeProcess();
    let time = 0;
    const { run, releases, finishRelease } = releasingRun();

    const running = runInterruptibly(run, {
      proc: proc as any,
      now: () => time,
    });
    proc.emit("SIGINT", "SIGINT");
    time += REPEATED_SIGNAL_WINDOW - 1;
    proc.emit("SIGINT", "SIGINT");
    expect(proc.kill).not.toHaveBeenCalled();

    finishRelease();
    await expect(running).rejects.toBeInstanceOf(InterruptedError);
    expect(releases).toHaveBeenCalledOnce();
    expect(proc.kill).toHaveBeenCalledExactlyOnceWith(42, "SIGINT");
  });

  it("exits at once on a later signal while the hold is released", async () => {
    const proc = fakeProcess();
    let time = 0;
    const { run, finishRelease } = releasingRun();

    const running = runInterruptibly(run, {
      proc: proc as any,
      now: () => time,
    });
    proc.emit("SIGINT", "SIGINT");
    time += REPEATED_SIGNAL_WINDOW;
    proc.emit("SIGINT", "SIGINT");
    expect(proc.kill).toHaveBeenCalledExactlyOnceWith(42, "SIGINT");
    expect(proc.listenerCount("SIGINT")).toBe(0);

    finishRelease();
    await expect(running).rejects.toBeInstanceOf(InterruptedError);
    expect(proc.kill).toHaveBeenCalledOnce();
  });

  it("returns the result of a run without a signal, and stops listening", async () => {
    const proc = fakeProcess();

    await expect(
      runInterruptibly(async (signal) => signal.aborted, {
        proc: proc as any,
      }),
    ).resolves.toBe(false);
    expect(proc.kill).not.toHaveBeenCalled();
    expect(proc.listenerCount("SIGINT")).toBe(0);
    expect(proc.listenerCount("SIGTERM")).toBe(0);
  });
});
