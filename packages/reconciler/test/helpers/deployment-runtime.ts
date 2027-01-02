import {
  REDELIVERY_DELAY_BASE,
  WorkflowRunner,
  type EffectClient,
  type HeapClient,
  type Runtime,
} from "@notation/durable/runtime";
import { SqliteRuntime, createSqliteDb } from "@notation/durable/sqlite/node";
import type { BaseResource } from "@notation/resource";
import pino from "pino";
import { createWorkflowRouter, workflow } from "@notation/durable";
import { createProcessCrash, type ProcessCrash } from "@notation/test-utils";
import * as durable from "../../src/durable";
import type { ReconcilerEvent } from "../../src/events";
import type { ResourceRegistry } from "../../src/resource-registry";
import type { Overrides } from "../../src/overrides";

/**
 * A retry delay has to outlive the heap write that follows it. The workflow
 * loop continues inline for a delay that has already elapsed by the time it
 * is reached, so a delay shorter than a SQLite write runs the retry in the
 * same execution — which is the opposite of what the tests that use this delay assert.
 */
export const RETRY_AFTER_MS = 50;
export const PAST_RETRY_MS = RETRY_AFTER_MS + 25;

const logger = pino({ level: "silent" });

/**
 * A durable runtime in memory for one deployment, which deploys and destroys
 * the resources in `resources`. A test changes that array, or `options`,
 * between runs. The runtime in `in-memory-runtime.ts` takes the resources of
 * each run instead, and clears the credentials held in memory, as a new
 * process does.
 */
export function createRuntime(
  resources: BaseResource[],
  deploymentId: string,
  options: {
    maxOperationAttempts?: number;
    crashAfterStep?: string;
    /** The run in which it crashes. Without it, the first one that reaches the step. */
    crashInRun?: string;
    /**
     * Fails the effect settle with this number, from 1, as if the process
     * died after perform.
     */
    failSettle?: number;
    registry?: ResourceRegistry;
    driftDetection?: boolean;
    dryRun?: boolean;
    emit?: (event: ReconcilerEvent) => void;
    overrides?: Overrides;
    /** How long a lease on the deployment hold lasts. */
    leaseDuration?: number;
    /** How often each execution's lease is renewed. */
    renewInterval?: number;
    /** The concurrency limit of deploy's and destroy's graphs. */
    concurrency?: number;
    aws?: durable.DurableWorkflowOptions["aws"];
    confirmTarget?: string;
    /** Read at execution time, as is `dryRun`. */
    approval?: durable.DurableWorkflowOptions["approval"];
    reporter?: durable.DurableWorkflowOptions["reporter"];
  } = {},
) {
  const database = createSqliteDb({ path: ":memory:" });
  let skew = 0;
  const sqliteRuntime = new SqliteRuntime(database, {
    clock: () => Date.now() + skew,
  });
  // Each delivery runs as a process of its own, and a simulated crash stops
  // the whole process, not only the branch of the graph that crashed.
  const processes = createProcessCrash();
  const runtime: Runtime = {
    clock: sqliteRuntime.clock,
    executions: processes.wrap(sqliteRuntime.executions),
    effects: processes.wrap(
      options.failSettle
        ? failSettle(sqliteRuntime.effects, options.failSettle, processes)
        : sqliteRuntime.effects,
    ),
    heap: processes.wrap(
      options.crashAfterStep
        ? new CrashAfterWriteHeap(
            sqliteRuntime.heap,
            options.crashAfterStep,
            processes,
            options.crashInRun,
          )
        : sqliteRuntime.heap,
    ),
    stores: processes.wrap(sqliteRuntime.stores),
    joins: processes.wrap(sqliteRuntime.joins),
    requireStepKeys: sqliteRuntime.requireStepKeys,
    prune: (options) => sqliteRuntime.prune(options),
  };
  const storeClient = runtime.stores;
  const state = new durable.DurableStateBackend(storeClient, deploymentId);
  const leaseDuration =
    options.leaseDuration ?? durable.DEPLOYMENT_HOLD_LEASE_DURATION;
  // One lease for each execution, as if each ran in its own process.
  const leases = new Map<string, durable.DeploymentHoldLease>();
  const leaseOf = (executionId: string) => {
    let lease = leases.get(executionId);
    if (!lease) {
      // The lease outlives a crash until `abandon` stops it.
      lease = durable.keepDeploymentHold({
        storeClient: sqliteRuntime.stores,
        deploymentId,
        executionId,
        duration: leaseDuration,
        renewInterval: options.renewInterval,
        clock: sqliteRuntime.clock,
      });
      leases.set(executionId, lease);
    }
    return lease;
  };
  const deploy = workflow(async function* (step, event) {
    yield* durable.deploy(step, {
      executionId: event.executionId,
      resources,
      state,
      lease: leaseOf(event.executionId),
      registry: options.registry,
      driftDetection: options.driftDetection ?? false,
      // Read at execution time, so a test can switch it between runs.
      dryRun: options.dryRun,
      emit: options.emit,
      maxOperationAttempts: options.maxOperationAttempts,
      app: "shop",
      stage: "prod",
      // Read at execution time, as is `dryRun`.
      overrides: options.overrides,
      concurrency: options.concurrency,
      aws: options.aws,
      confirmTarget: options.confirmTarget,
      approval: options.approval,
      reporter: options.reporter,
    });
  });
  const destroy = workflow(async function* (step, event) {
    yield* durable.destroy(step, {
      executionId: event.executionId,
      resources,
      state,
      lease: leaseOf(event.executionId),
      registry: options.registry,
      emit: options.emit,
      maxOperationAttempts: options.maxOperationAttempts,
      concurrency: options.concurrency,
      aws: options.aws,
      confirmTarget: options.confirmTarget,
      approval: options.approval,
      reporter: options.reporter,
    });
  });
  const router = createWorkflowRouter({ deploy, destroy });
  const runner = new WorkflowRunner(runtime, { router, logger });

  /**
   * Runs one delivery of the execution, admitting it first if it has no
   * record, and acknowledges the outcome as the dispatcher would. A failed
   * outcome rejects with the recorded error. A delivery that rejects releases
   * its lease, and the test clock skips the redelivery delay so the next
   * call can deliver the execution again.
   */
  async function deliver(workflowId: string, executionId: string) {
    if (!(await runtime.executions.get(executionId))) {
      const admission = await runtime.executions.admit({
        executionId,
        workflowId,
        params: {},
        context: new Map(),
      });
      if (admission.status === "rejected") throw new Error(admission.message);
    }
    const [lease] = await runtime.executions.claimDue({
      limit: 1,
      duration: 60_000,
      filter: { executionIds: [executionId] },
    });
    if (!lease) throw new Error(`Execution ${executionId} is not due`);

    let outcome;
    try {
      outcome = await processes.run(() =>
        runner.run(
          { workflowId, executionId, params: {}, context: new Map() },
          { lease, signal: new AbortController().signal },
        ),
      );
    } catch (error) {
      await runtime.executions.release({ lease });
      skew += REDELIVERY_DELAY_BASE;
      throw error;
    }
    await runtime.executions.acknowledge({ lease, outcome });
    if (outcome.status === "failed") throw outcome.error;
    // `NodeDurableRuntime.run` also rejects for a parked execution.
    if (outcome.status === "diverged") throw new Error(outcome.message);
    return outcome;
  }

  return {
    runtime,
    state,
    storeClient,
    database,
    execution(executionId: string) {
      return runtime.executions.get(executionId);
    },
    run(executionId: string) {
      return deliver("deploy", executionId);
    },
    destroy(executionId: string) {
      return deliver("destroy", executionId);
    },
    /** Moves the runtime clock forward, so a suspended step is due. */
    advance(ms: number) {
      skew += ms;
    },
    /** The lease that the process of the execution keeps. */
    lease: leaseOf,
    /**
     * Stops the process of the execution, as a crash does, and moves the
     * clock past the end of its lease.
     */
    async abandon(executionId: string) {
      await leases.get(executionId)?.stop();
      leases.delete(executionId);
      skew += leaseDuration;
    },
    close() {
      for (const lease of leases.values()) void lease.stop();
      database.close();
    },
  };
}

/** Crashes the process after the named step is recorded. */
class CrashAfterWriteHeap implements HeapClient {
  #crashed = false;

  constructor(
    private readonly inner: HeapClient,
    private readonly crashAfterStep: string,
    private readonly crash: ProcessCrash,
    private readonly run?: string,
  ) {}

  readStep(params: { executionId: string; stepKey: string }) {
    return this.inner.readStep(params);
  }

  readHistory(params: Parameters<HeapClient["readHistory"]>[0]) {
    return this.inner.readHistory(params);
  }

  deleteSteps(params: Parameters<HeapClient["deleteSteps"]>[0]) {
    return this.inner.deleteSteps(params);
  }

  recordCancellation(params: Parameters<HeapClient["recordCancellation"]>[0]) {
    return this.inner.recordCancellation(params);
  }

  async writeStep(params: Parameters<HeapClient["writeStep"]>[0]) {
    const result = await this.inner.writeStep(params);
    if (
      !this.#crashed &&
      params.stepKey === this.crashAfterStep &&
      (this.run === undefined || params.lease.executionId === this.run) &&
      params.done
    ) {
      this.#crashed = true;
      throw this.crash.crash();
    }
    return result;
  }
}

/** Crashes the process at the effect settle with this number, from 1. */
function failSettle(
  inner: EffectClient,
  nth: number,
  crash: ProcessCrash,
): EffectClient {
  let settles = 0;
  return {
    begin: (request) => inner.begin(request),
    watch: (request) => inner.watch(request),
    getEffect: (effectId) => inner.getEffect(effectId),
    deleteWaitersForExecution: (executionId) =>
      inner.deleteWaitersForExecution(executionId),
    settle(request) {
      settles += 1;
      if (settles !== nth) return inner.settle(request);
      return Promise.reject(crash.crash());
    },
  };
}

export async function readHolder(
  runtime: ReturnType<typeof createRuntime>,
  deploymentId: string,
) {
  const hold = runtime.storeClient.store(
    durable.deploymentHoldStore,
    deploymentId,
  );
  const holder = durable.deploymentHolder((await hold.get()).state);
  return typeof holder === "string" ? holder : (holder?.executionId ?? null);
}
