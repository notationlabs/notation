import {
  REDELIVERY_DELAY_BASE,
  WorkflowRunner,
  type EffectClient,
  type HeapClient,
  type Runtime,
} from "@notation/durable/runtime";
import { SqliteRuntime, createSqliteDb } from "@notation/durable/sqlite/node";
import { createWorkflowRouter, workflow } from "@notation/durable";
import type { BaseResource } from "@notation/resource";
import { createProcessCrash, type ProcessCrash } from "@notation/test-utils";
import pino from "pino";
import { clearHeldCredentials } from "../../src/credentials";
import * as durable from "../../src/durable";
import type { ReconcilerEvent } from "../../src/events";
import type { RunApproval } from "../../src/approval";
import type { Overrides } from "../../src/overrides";
import type { ResourceRegistry } from "../../src/resource-registry";

/**
 * Crashes the process after the first write that completes a matching step,
 * and again in later deliveries, up to `crashes` times in all. This is what
 * happens when a process stops after a step is recorded and before the
 * workflow goes on.
 */
class CrashAfterWriteHeap implements HeapClient {
  constructor(
    private readonly inner: HeapClient,
    private readonly crashAfterStep: string | RegExp,
    private readonly crash: ProcessCrash,
    private crashes: number,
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
      this.crashes > 0 &&
      (typeof this.crashAfterStep === "string"
        ? params.stepKey === this.crashAfterStep
        : this.crashAfterStep.test(params.stepKey)) &&
      params.done
    ) {
      this.crashes -= 1;
      throw this.crash.crash();
    }
    return result;
  }
}

/**
 * Crashes the process once, at the settle of one effect. This is what
 * happens when a process stops after the provider call of the effect and
 * before its result is recorded. The effect stays pending.
 */
class CrashBeforeSettleEffects implements EffectClient {
  #crashed = false;

  constructor(
    private readonly inner: EffectClient,
    private readonly crashBeforeSettle: string | RegExp,
    private readonly crash: ProcessCrash,
  ) {}

  begin(params: Parameters<EffectClient["begin"]>[0]) {
    return this.inner.begin(params);
  }

  async settle(params: Parameters<EffectClient["settle"]>[0]) {
    if (
      !this.#crashed &&
      (typeof this.crashBeforeSettle === "string"
        ? params.effectId === this.crashBeforeSettle
        : this.crashBeforeSettle.test(params.effectId))
    ) {
      this.#crashed = true;
      throw this.crash.crash();
    }
    return this.inner.settle(params);
  }

  watch(params: Parameters<EffectClient["watch"]>[0]) {
    return this.inner.watch(params);
  }

  getEffect(effectId: string) {
    return this.inner.getEffect(effectId);
  }

  deleteWaitersForExecution(executionId: string) {
    return this.inner.deleteWaitersForExecution(executionId);
  }
}

/**
 * A durable runtime in memory, for tests that deploy. Each deploy runs as
 * the deploy of the app `shop` to the stage `prod`. Each delivery runs as a
 * process of its own, and a simulated crash stops the whole process: the
 * branches of the deploy's graph that run at the same time as the one that
 * crashed record nothing more.
 */
export function createRuntime(
  options: {
    /**
     * Crashes the process after the step with this key, or after the first
     * step whose key matches this pattern.
     */
    crashAfterStep?: string | RegExp;
    /** How often it crashes after such a step. Once by default. */
    crashes?: number;
    /** The ID, or a pattern for the ID, of an effect whose settle fails once. */
    crashBeforeSettle?: string | RegExp;
    driftDetection?: boolean;
    deploymentId?: string;
    registry?: ResourceRegistry;
    approval?: RunApproval;
    /** The limit of nodes with a live step, as `--concurrency` sets it. */
    concurrency?: number;
  } = {},
) {
  const database = createSqliteDb({ path: ":memory:" });
  let skew = 0;
  const sqliteRuntime = new SqliteRuntime(database, {
    clock: () => Date.now() + skew,
  });
  const processes = createProcessCrash();
  const runtime: Runtime = {
    clock: sqliteRuntime.clock,
    executions: processes.wrap(sqliteRuntime.executions),
    effects: processes.wrap(
      options.crashBeforeSettle
        ? new CrashBeforeSettleEffects(
            sqliteRuntime.effects,
            options.crashBeforeSettle,
            processes,
          )
        : sqliteRuntime.effects,
    ),
    heap: processes.wrap(
      options.crashAfterStep
        ? new CrashAfterWriteHeap(
            sqliteRuntime.heap,
            options.crashAfterStep,
            processes,
            options.crashes ?? 1,
          )
        : sqliteRuntime.heap,
    ),
    stores: processes.wrap(sqliteRuntime.stores),
    joins: processes.wrap(sqliteRuntime.joins),
    requireStepKeys: sqliteRuntime.requireStepKeys,
    prune: (options) => sqliteRuntime.prune(options),
  };
  const state = new durable.DurableStateBackend(
    runtime.stores,
    options.deploymentId ?? "credentials",
  );
  let resources: BaseResource[] = [];
  let currentOverrides: Overrides | undefined;
  const events: ReconcilerEvent[] = [];
  // One lease for each execution, as if each ran in its own process.
  const leases = new Map<string, durable.DeploymentHoldLease>();
  const leaseOf = (executionId: string) => {
    let lease = leases.get(executionId);
    if (!lease) {
      lease = durable.keepDeploymentHold({
        storeClient: sqliteRuntime.stores,
        deploymentId: state.deploymentId,
        executionId,
        clock: sqliteRuntime.clock,
      });
      leases.set(executionId, lease);
    }
    return lease;
  };
  const router = createWorkflowRouter({
    deploy: workflow(async function* (step, event) {
      yield* durable.deploy(step, {
        executionId: event.executionId,
        resources,
        state,
        lease: leaseOf(event.executionId),
        registry: options.registry,
        approval: options.approval,
        driftDetection: options.driftDetection ?? false,
        concurrency: options.concurrency,
        app: "shop",
        stage: "prod",
        overrides: currentOverrides,
        emit: (event) => {
          events.push(event);
        },
      });
    }),
    destroy: workflow(async function* (step, event) {
      yield* durable.destroy(step, {
        executionId: event.executionId,
        resources,
        state,
        lease: leaseOf(event.executionId),
        registry: options.registry,
        approval: options.approval,
        emit: (event) => {
          events.push(event);
        },
      });
    }),
  });
  const runner = new WorkflowRunner(runtime, {
    router,
    logger: pino({ level: "silent" }),
  });

  function deploy(
    executionId: string,
    declared: BaseResource[],
    overrides?: Overrides,
  ) {
    return deliver("deploy", executionId, declared, overrides);
  }

  async function deliver(
    workflowId: "deploy" | "destroy",
    executionId: string,
    declared: BaseResource[],
    overrides?: Overrides,
  ) {
    resources = declared;
    currentOverrides = overrides;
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
    state,
    stores: sqliteRuntime.stores,
    crash: processes.crash,
    events,
    /** The lease that the process of the execution keeps. */
    leaseOf,
    deploy,
    destroy(executionId: string, declared: BaseResource[]) {
      clearHeldCredentials();
      return deliver("destroy", executionId, declared);
    },
    /**
     * Delivers a deploy as a newly started process does, with no credential
     * values in memory. The execution is admitted if it is new, and
     * redelivered otherwise, as after `abandon`.
     */
    nextProcess(
      executionId: string,
      declared: BaseResource[],
      overrides?: Overrides,
    ) {
      clearHeldCredentials();
      return deploy(executionId, declared, overrides);
    },
    /** Moves the clock forward, as for a suspended execution's wait. */
    advance(ms: number) {
      skew += ms;
    },
    /**
     * Stops the process of the execution, as a crash does, and moves the
     * clock past the end of its lease.
     */
    async abandon(executionId: string) {
      await leases.get(executionId)?.stop();
      leases.delete(executionId);
      skew += durable.DEPLOYMENT_HOLD_LEASE_DURATION;
    },
    /** The number of rows in a table of the SQLite runtime. */
    rows(table: string): number {
      return database
        .query<{ count: number }>(`select count(*) as count from "${table}"`)
        .get()!.count;
    },
    /** Every row of every table, as text. */
    dump(): string {
      const tables = database
        .query<{ name: string }>(
          "select name from sqlite_master where type = 'table'",
        )
        .all();
      return tables
        .map(({ name }) =>
          JSON.stringify(
            database.query(`select * from "${name}"`).all(),
            (_key, value) =>
              value instanceof Uint8Array
                ? Buffer.from(value).toString("utf8")
                : typeof value === "bigint"
                  ? String(value)
                  : value,
          ),
        )
        .join("\n");
    },
    close() {
      for (const lease of leases.values()) void lease.stop();
      database.close();
    },
  };
}
