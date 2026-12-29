/**
 * The deployment hold: an exclusive claim on a deployment for the length of a
 * workflow execution. The holder keeps it with a lease, which the process
 * that runs the execution renews, and which expires when that process stops.
 */
import { hasTag } from "@notation/resource";
import type { ReconcilerEventEmitter } from "../events";
import { guardChanges } from "../guard-changes";
import type { DurableStateBackend } from "./state-backend";
import { durableEmitter, isEmitStep, scopeStep } from "./step";
import {
  deploymentHolder,
  deploymentHoldStore,
  type DeploymentHoldState,
} from "./stores";
import {
  InfrastructureError,
  type DurableStep,
  type StoreClient,
  type WorkflowStore,
} from "./sdk";

/** How long a lease lasts after it is written, in milliseconds. */
export const DEPLOYMENT_HOLD_LEASE_DURATION = 60_000;

/** How often the process that holds a deployment renews its lease. */
export const DEPLOYMENT_HOLD_RENEW_INTERVAL = 15_000;

type Holder = ReturnType<typeof deploymentHolder>;

function withHolder(
  state: DeploymentHoldState,
  lease: Exclude<Holder, string>,
): DeploymentHoldState {
  return "holder" in state ? { holder: lease } : { version: 2, lease };
}

/**
 * The lease of one execution on the hold of a deployment, kept by the process
 * that runs the execution. Create it with `keepDeploymentHold`.
 */
export type DeploymentHoldLease = {
  readonly deploymentId: string;
  readonly executionId: string;
  /** How long the lease lasts after each write, in milliseconds. */
  readonly duration: number;
  /**
   * The clock that the lease's expiry times are read with. It must be the
   * clock of the durable runtime, which a timed wait for the hold reads.
   */
  readonly clock: () => number;
  /**
   * Resolves if this execution still holds the deployment, and at least half
   * of the lease is left. It renews the lease first if less is left. Throws
   * `DeploymentHoldLostError` if another execution took the hold since, even
   * if that execution has released it again.
   */
  assertHeld(): Promise<void>;
  /** Aborts outstanding requests on loss or when the last confirmation goes stale. */
  changeSignal(): AbortSignal;
  /** Renews the lease now, and throws as `assertHeld` does. */
  renew(): Promise<void>;
  /** Renews the lease in a format that v0.40 can't take over. */
  shutOutOldVersions(): Promise<void>;
  /**
   * True after stop, release or a renewal that found another holder.
   * It does not read the hold, so a takeover can go unnoticed until renewal.
   */
  readonly lost: boolean;
  /**
   * Stops the renewal, and waits for a renewal that is in flight. The hold
   * stays with this execution until its lease expires.
   */
  stop(): Promise<void>;
  /**
   * Stops the renewal and clears the hold, if this execution holds it. Every
   * `assertHeld` after this throws, and a run that is still waiting for the
   * hold fails instead of taking it.
   */
  release(): Promise<void>;
  /** True once `release` has been called. */
  readonly released: boolean;
};

/**
 * Thrown before a cloud operation or a state write of an execution that no
 * longer holds its deployment, for example after its process slept past the
 * end of its lease and another execution took the hold. It fails the
 * execution.
 */
export class DeploymentHoldLostError extends Error {
  readonly _tag = "DeploymentHoldLostError" as const;

  constructor(deploymentId: string, executionId: string) {
    super(
      `Execution ${executionId} no longer holds ${deploymentId}, so it ` +
        `stopped before its next change. Run the command again.`,
    );
    this.name = "DeploymentHoldLostError";
  }

  static is(error: unknown): error is DeploymentHoldLostError {
    return hasTag(error, "DeploymentHoldLostError");
  }
}

/**
 * Keeps the lease of `executionId` on the hold of `deploymentId` while the
 * execution runs in this process. Call it before the execution starts, and
 * call `stop` or `release` on the result when the execution ends or the
 * process stops running it. Pass the result to the workflow, which acquires
 * the hold and calls `assertHeld` before each cloud operation.
 *
 * Every `renewInterval`, the lease is extended by `duration` if this
 * execution holds the deployment. Before the execution acquires the hold,
 * the renewal does nothing.
 */
export function keepDeploymentHold(params: {
  storeClient: StoreClient;
  deploymentId: string;
  executionId: string;
  duration?: number;
  renewInterval?: number;
  clock?: () => number;
}): DeploymentHoldLease {
  const {
    storeClient,
    deploymentId,
    executionId,
    duration = DEPLOYMENT_HOLD_LEASE_DURATION,
    renewInterval = DEPLOYMENT_HOLD_RENEW_INTERVAL,
    clock = Date.now,
  } = params;
  const hold = storeClient.store(deploymentHoldStore, deploymentId);

  // "waiting" until this process first finds the execution as the holder.
  // "lost" is final: a run never takes back a hold that it lost, because a
  // holder that took it in between may have changed the deployment.
  let status: "waiting" | "held" | "lost" = "waiting";
  // When this process sent its last successful renewal. The store starts the
  // lease when the renewal arrives, so the lease ends later than this says.
  let renewedAt = { clock: 0, uptime: 0 };
  let renewing: Promise<void> | undefined;
  let released = false;
  let shutOut = false;
  let changes: AbortController | undefined;
  let expiry: NodeJS.Timeout | undefined;
  // A function, so that TypeScript doesn't narrow `status` across an await.
  const isLost = () => status === "lost";

  function abortChanges() {
    clearTimeout(expiry);
    const pending = changes;
    changes = undefined;
    pending?.abort(new DeploymentHoldLostError(deploymentId, executionId));
  }

  function lose() {
    status = "lost";
    abortChanges();
  }

  // Start a timer only for clients that need a signal. A heartbeat can
  // extend the deadline while a long upload is in progress.
  function checkExpiry() {
    const left = freshFor();
    if (left <= 0) {
      abortChanges();
    } else {
      expiry = setTimeout(checkExpiry, Math.ceil(left));
      expiry.unref();
    }
  }

  function changeSignal(): AbortSignal {
    if (changes && !isFresh()) abortChanges();
    if (changes) return changes.signal;
    const controller = new AbortController();
    changes = controller;
    checkExpiry();
    return controller.signal;
  }

  async function writeRenewal(): Promise<void> {
    for (;;) {
      if (isLost()) return;
      const snapshot = await hold.get();
      if (!isHolder(deploymentHolder(snapshot.state), executionId)) {
        if (status === "held") lose();
        return;
      }
      const sentAt = { clock: clock(), uptime: performance.now() };
      const next = { executionId, expiresAt: sentAt.clock + duration };
      const result = await hold.updateFrom(snapshot, () =>
        shutOut
          ? { version: 2, lease: next }
          : withHolder(snapshot.state, next),
      );
      if (!result.updated) continue;
      // `release` may have run while the write was in flight.
      if (isLost()) return;
      if (changes && !isFresh()) abortChanges();
      status = "held";
      renewedAt = sentAt;
      return;
    }
  }

  function renewOnce(): Promise<void> {
    renewing ??= writeRenewal().finally(() => {
      renewing = undefined;
    });
    return renewing;
  }

  async function renew(): Promise<void> {
    // A timer read can have started before acquisition. If it saw the
    // previous holder, only a new read can tell us whether we lost the hold.
    if (status === "waiting" && renewing) {
      await renewing.catch(() => {});
      if (isFresh()) return;
    }
    if (!isLost()) await renewOnce();
    // The workflow has acquired the hold before it calls this, so a
    // record that doesn't name this execution means the hold was lost.
    if (status !== "held") {
      lose();
      throw new DeploymentHoldLostError(deploymentId, executionId);
    }
  }

  function freshFor(): number {
    // The clock can be set back, and the uptime can stand still while the
    // machine sleeps.
    const age = Math.max(
      clock() - renewedAt.clock,
      performance.now() - renewedAt.uptime,
    );
    return status === "held" ? duration / 2 - age : 0;
  }

  function isFresh(): boolean {
    return freshFor() > 0;
  }

  const timer = setInterval(() => {
    // A failed renewal is tried again at the next interval, and
    // `assertHeld` renews an old lease itself.
    renewOnce().catch(() => {});
  }, renewInterval);
  timer.unref?.();

  return {
    deploymentId,
    executionId,
    duration,
    clock,
    async assertHeld() {
      // A renewal can take so long that the lease is old again.
      while (!isFresh()) await renew();
    },
    renew,
    async shutOutOldVersions() {
      shutOut = true;
      // A renewal in flight can have built its write before this.
      await renewing?.catch(() => {});
      await renew();
    },
    changeSignal,
    async stop() {
      clearInterval(timer);
      // A delayed provider retry still has this lease in its async context.
      lose();
      await renewing?.catch(() => {});
    },
    get released() {
      return released;
    },
    get lost() {
      return isLost();
    },
    async release() {
      clearInterval(timer);
      released = true;
      lose();
      for (;;) {
        const snapshot = await hold.get();
        if (!isHolder(deploymentHolder(snapshot.state), executionId)) return;
        const result = await hold.updateFrom(snapshot, () =>
          withHolder(snapshot.state, null),
        );
        if (result.updated) return;
      }
    },
  };
}

type DeploymentHoldOptions = {
  /** Deployment identity comes from the state backend. */
  state: DurableStateBackend;
  dryRun?: boolean;
  executionId: string;
  lease: DeploymentHoldLease;
  emit?: ReconcilerEventEmitter;
};

/**
 * Takes the hold when it is free or its lease has expired, and otherwise
 * waits. A lease that expires writes nothing, so the wait also ends when the
 * lease that this run read runs out. By then a live holder has renewed it,
 * and the run waits again.
 */
async function* acquireDeploymentHold(
  step: DurableStep,
  opts: DeploymentHoldOptions,
): AsyncGenerator<any, WorkflowStore<DeploymentHoldState>, any> {
  const { executionId, lease } = opts;
  const hold = step.store(deploymentHoldStore, { id: opts.state.deploymentId });
  let announced = false;

  // A store update normally wakes the waiter. Each wait adds three
  // steps to the journal.
  for (let attempt = 0; ; attempt++) {
    const snapshot = yield* hold.get(`notation:hold:inspect:${attempt}`);
    // A step, so that a replay takes the same branch. The check of the lease
    // runs inside it for the same reason. A run whose lease was released,
    // for example after Ctrl-C, can go on running in a long-lived host, and
    // must not take the hold once the holder lets it go.
    const now = yield* step.run(`notation:hold:now:${attempt}`, () => {
      if (lease.released) {
        throw new DeploymentHoldLostError(opts.state.deploymentId, executionId);
      }
      return lease.clock();
    });
    const holder = deploymentHolder(snapshot.state);
    if (holder === null || leaseEnd(holder) <= now) {
      const result = yield* hold.updateFrom(
        `notation:hold:acquire:${attempt}`,
        snapshot,
        () => {
          // Checked again here, as a release between the clock read and this
          // write would otherwise find nothing to clear.
          if (lease.released) {
            throw new DeploymentHoldLostError(
              opts.state.deploymentId,
              executionId,
            );
          }
          const next = { executionId, expiresAt: now + lease.duration };
          if (opts.dryRun) return withHolder(snapshot.state, next);
          return { version: 2, lease: next };
        },
      );
      if (result.updated) return hold;
      // Another run wrote the hold first. Read it again.
      continue;
    }

    const holderExecutionId = holderId(holder)!;
    if (!announced) {
      announced = true;
      yield* durableEmitter(
        scopeStep(step, "notation:hold"),
        opts.emit,
      )({
        level: "warn",
        event: "reconciler.hold.waiting",
        deploymentId: opts.state.deploymentId,
        executionId,
        holderExecutionId,
      });
    }
    // Blood writes the SQLite row directly. Its release doesn't notify
    // store waiters, so check that holder again within two seconds.
    const deadline = holderExecutionId.startsWith("blood:")
      ? Math.min(leaseEnd(holder), now + 2_000)
      : leaseEnd(holder);
    yield* hold.when(
      `notation:hold:wait:${attempt}`,
      (state) => holderId(deploymentHolder(state)) !== holderExecutionId,
      { deadline },
    );
  }
}

/**
 * Runs `body` while holding the deployment, and releases the hold when `body`
 * completes or throws. `body` gets a step that calls `lease.assertHeld()`
 * before each step it runs, other than an event's delivery. A step that
 * replays its recorded result does not call it.
 *
 * An `InfrastructureError` keeps the hold, because it ends the delivery
 * rather than the execution, and the dispatcher delivers the execution again.
 * A shared store also refuses a write of an execution that lost the hold with
 * this error, and the execution then fails.
 * An execution whose process stops keeps the hold until its lease expires.
 */
export async function* withDeploymentHold(
  step: DurableStep,
  opts: DeploymentHoldOptions,
  body: (step: DurableStep) => AsyncGenerator<any, void, any>,
): AsyncGenerator<any, void, any> {
  const { lease } = opts;
  if (
    lease.executionId !== opts.executionId ||
    lease.deploymentId !== opts.state.deploymentId
  ) {
    throw new Error(
      `The lease belongs to execution ${lease.executionId} of ${lease.deploymentId}, not execution ${opts.executionId} of ${opts.state.deploymentId}`,
    );
  }
  const hold = yield* acquireDeploymentHold(step, opts);
  try {
    const guarded = guardStep(step, lease);
    // The previous holder may have removed the last shared record. An
    // execution that an older version has taken past this point can't run a
    // new step here, and has already read the shared records.
    if (
      opts.state.checkLocalCopy &&
      (yield* step.patched("notation:check-local-copy"))
    ) {
      yield* guarded.run(
        "notation:check-local-copy",
        opts.state.checkLocalCopy,
      );
    }
    yield* body(guarded);
  } catch (caught) {
    const error = InfrastructureError.is(caught)
      ? ((await lostHold(lease)) ?? caught)
      : caught;
    if (InfrastructureError.is(error)) throw error;
    // Not a step: a resumed execution can fail before it has replayed all of
    // its recorded steps. Durable would then stop it at a new step, and
    // report that step in place of this error.
    await lease.release();
    throw error;
  }
  // Durable records the step kind as well as its key. Keep store.update
  // so a host can replay the release of a workflow from v0.39.1.
  try {
    yield* hold.update("notation:hold:release", (draft) => {
      // Returning the unchanged draft would commit a new lease for the
      // next holder. Throwing cancels the update, also on a conflict retry.
      if (!isHolder(deploymentHolder(draft), opts.executionId)) {
        throw new DeploymentHoldLostError(
          opts.state.deploymentId,
          opts.executionId,
        );
      }
      return withHolder(draft, null);
    });
  } catch (error) {
    if (!DeploymentHoldLostError.is(error)) throw error;
  }
  await lease.stop();
}

async function lostHold(
  lease: DeploymentHoldLease,
): Promise<DeploymentHoldLostError | undefined> {
  try {
    await lease.renew();
  } catch (error) {
    if (DeploymentHoldLostError.is(error)) return error;
  }
}

/**
 * Wraps `step` so that each step it runs checks the lease first, and again
 * before each request that changes the provider. The check runs inside the
 * step, so a step that replays its recorded result skips it.
 * Event delivery is left out, so that a run that lost the hold still reports
 * the failure of the operation that found it.
 *
 * Store writes do not go through `run`, so the writes of resource records
 * check `lease.lost` themselves. See `persistResourceState`.
 */
function guardStep(step: DurableStep, lease: DeploymentHoldLease): DurableStep {
  const run = ((key: unknown, fn: () => unknown, ...rest: unknown[]) => {
    // A step without a key is keyed by its call site, which would be here.
    if (typeof key !== "string") {
      throw new Error("A step inside the deployment hold needs a key");
    }
    const guarded = isEmitStep(fn)
      ? fn
      : async () => {
          await lease.assertHeld();
          return guardChanges(lease.assertHeld, fn, lease.changeSignal);
        };
    return (step.run as (...args: unknown[]) => any)(key, guarded, ...rest);
  }) as DurableStep["run"];

  const effect: DurableStep["effect"] = (key, descriptor) =>
    step.effect(key, {
      ...descriptor,
      perform: async (effectId) => {
        await lease.assertHeld();
        return guardChanges(
          lease.assertHeld,
          () => descriptor.perform(effectId),
          lease.changeSignal,
        );
      },
      lookup: async (effectId) => {
        try {
          await lease.assertHeld();
          return await guardChanges(
            lease.assertHeld,
            () => descriptor.lookup(effectId),
            lease.changeSignal,
          );
        } catch (error) {
          if (!DeploymentHoldLostError.is(error)) throw error;
          // Returned, because durable looks the effect up again later when
          // the lookup throws, and the execution would not stop.
          return { status: "failed", error };
        }
      },
    });

  return { ...step, run, effect };
}

function isHolder(holder: Holder, executionId: string): boolean {
  return holderId(holder) === executionId;
}

// A holder in the format before leases matches no execution.
function holderId(holder: Holder): string | null {
  return typeof holder === "object" && holder !== null
    ? holder.executionId
    : null;
}

// A holder in the format before leases reads as expired.
function leaseEnd(holder: Exclude<Holder, null>): number {
  return typeof holder === "string" ? 0 : holder.expiresAt;
}

/** Called inside the hold, after checking the approval against the projected IDs. */
export async function* upgradeResourceIds(
  step: DurableStep,
  opts: DeploymentHoldOptions,
) {
  if (!opts.dryRun) {
    yield* step.run("notation:resource-ids", async () => {
      await opts.state.upgrade(opts.lease, opts.emit);
      return null;
    });
  }
}
