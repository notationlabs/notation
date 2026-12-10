import {
  keepDeploymentHold,
  type DeploymentHoldLease,
} from "@notation/reconciler/durable";
import type { DeploymentIdentity } from "src/config/deployment";
import { withRuntime, type NodeDurableRuntime } from "../durable-runtime";

/**
 * Runs `run` with a runtime for the deployment and a lease on its hold for
 * `executionId`, which this process renews until `run` settles.
 *
 * When `signal` aborts, the lease is released, and the returned promise
 * rejects with the signal's reason once the release is written. The
 * execution isn't stopped. It fails at its next cloud operation, because the
 * lease is lost, and a runtime that this function created closes when the
 * execution ends. A process that must stop at once, such as the CLI after
 * Ctrl-C, exits after the rejection.
 */
export function runHoldingDeployment(
  opts: {
    deployment: DeploymentIdentity;
    runtime?: NodeDurableRuntime;
    databasePath?: string;
    executionId: string;
    signal?: AbortSignal;
  },
  run: (
    runtime: NodeDurableRuntime,
    lease: DeploymentHoldLease,
  ) => Promise<unknown>,
): Promise<void> {
  const { executionId, signal } = opts;
  if (signal?.aborted) return Promise.reject(signal.reason);

  let lease: DeploymentHoldLease | undefined;
  const running = withRuntime(opts, async (runtime) => {
    lease = keepDeploymentHold({
      storeClient: runtime.storeClient,
      deploymentId: runtime.deploymentId,
      executionId,
    });
    try {
      await run(runtime, lease);
    } finally {
      await lease.stop();
    }
  });
  if (!signal) return running;

  return new Promise<void>((resolve, reject) => {
    let aborted = false;
    const onAbort = () => {
      aborted = true;
      Promise.resolve(lease?.release()).then(
        () => reject(signal.reason),
        reject,
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    running.then(
      () => {
        signal.removeEventListener("abort", onAbort);
        if (!aborted) resolve();
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        if (!aborted) reject(error);
      },
    );
  });
}
