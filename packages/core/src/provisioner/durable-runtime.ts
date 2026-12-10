import { EventEmitter } from "node:events";
import {
  ExecutionDispatcher,
  WorkflowCancelledError,
  WorkflowRunner,
  createExecutionObserver,
  type ExecutionRecord,
  type WorkflowInvoker,
  type WorkflowRouter,
} from "@notation/durable/runtime";
import { SqliteRuntime, createSqliteDb } from "@notation/durable/sqlite/node";
import { DurableStateBackend } from "@notation/reconciler/durable";
import type { DurableValue } from "@notation/resource";
import type { StoreClient } from "@notation/durable/runtime";
import pino, { type Logger } from "pino";
import { filePaths } from "src/utils/paths";
import {
  resolveDeploymentId,
  type DeploymentIdentity,
} from "src/config/deployment";
import { ExecutionAdmissionError } from "@notation/durable";

function resolveDatabasePath(): string {
  return process.env.NOTATION_DATABASE_PATH ?? filePaths.database();
}

export type NodeDurableRuntimeOptions = {
  deployment: DeploymentIdentity;
  databasePath?: string;
  logger?: Logger;
  /**
   * How long a delivery's lease lasts unless renewed, in milliseconds. This
   * is the dispatcher's lease on one delivery, not the deployment hold.
   */
  leaseDuration?: number;
};

/**
 * The execution ID is required rather than defaulted, so that the caller
 * knows it before the run starts. Generation belongs to the outermost caller
 * (e.g. the CLI, which prints the ID before any provider work).
 */
export type RunWorkflowOptions = {
  workflowId: string;
  executionId: string;
  /**
   * Saved with a new execution, and given to each delivery of it. A run with
   * the ID of an existing execution gets the params that it started with,
   * not these.
   */
  params?: Record<string, DurableValue>;
};

/** Resident durable runtime used by Notation application commands. */
export class NodeDurableRuntime {
  readonly deployment: DeploymentIdentity;
  readonly deploymentId: string;
  readonly state: DurableStateBackend;
  /**
   * The stores of the runtime's database, for `keepDeploymentHold` in a host
   * that runs the deploy or destroy workflow itself.
   */
  readonly storeClient: StoreClient;
  readonly #database: ReturnType<typeof createSqliteDb>;
  readonly #runtime: SqliteRuntime;
  readonly #logger: Logger;
  readonly #leaseDuration: number | undefined;
  #running = false;

  constructor(opts: NodeDurableRuntimeOptions) {
    this.deployment = opts.deployment;
    this.deploymentId = resolveDeploymentId(opts.deployment);
    this.#logger = opts.logger ?? pino({ level: "silent" });
    this.#leaseDuration = opts.leaseDuration;
    this.#database = createSqliteDb({
      path: opts.databasePath ?? resolveDatabasePath(),
    });
    this.#runtime = new SqliteRuntime(this.#database);
    this.storeClient = this.#runtime.stores;
    this.state = new DurableStateBackend(
      this.#runtime.stores,
      this.deploymentId,
    );
  }

  /**
   * Runs one execution until it ends and returns its result. The dispatcher
   * delivers only this execution, so this process never resumes another
   * execution in the same database against its own resources.
   */
  async run(
    router: WorkflowRouter,
    opts: RunWorkflowOptions,
  ): Promise<unknown> {
    if (this.#running) {
      throw new Error("NodeDurableRuntime is already running a workflow");
    }
    this.#running = true;
    const runner = new WorkflowRunner(this.#runtime, {
      router,
      logger: this.#logger,
    });
    const invoker: WorkflowInvoker = {
      workflowEndEmitter: new EventEmitter(),
      deliver: (event, { lease, signal }) =>
        runner.run(event, { lease, signal, logger: this.#logger }),
    };
    const dispatcher = new ExecutionDispatcher(this.#runtime, {
      invoker,
      logger: this.#logger,
      filter: { executionIds: [opts.executionId] },
      concurrency: 1,
      leaseDuration: this.#leaseDuration,
    });
    try {
      // Admission runs before the dispatcher starts, because the dispatcher
      // claims a due execution at once and would deliver one bound to
      // another workflow or deployment before the check throws.
      await this.#admit(opts);
      dispatcher.start();
      const outcome = await createExecutionObserver(this.#runtime.executions, {
        notifier: invoker.workflowEndEmitter,
      }).wait(opts.executionId);
      if (!outcome) {
        throw new Error(`Execution ${opts.executionId} has no record`);
      }
      switch (outcome.status) {
        case "completed":
          return outcome.result;
        case "failed":
          throw outcome.error;
        case "cancelled":
          throw new WorkflowCancelledError(outcome);
        case "timed-out":
          // Unreachable: the wait has no timeout.
          throw new Error(`Timed out waiting for ${opts.executionId}`);
      }
    } finally {
      await dispatcher.stop();
      this.#running = false;
    }
  }

  /** Reads the execution record, for reporting on a run. */
  execution(executionId: string): Promise<ExecutionRecord | undefined> {
    return this.#runtime.executions.get(executionId);
  }

  /**
   * Admits a new execution, or checks that an existing one belongs to this
   * deployment and workflow, so a reused ID cannot replay one workflow's
   * recorded steps inside another.
   */
  async #admit({
    workflowId,
    executionId,
    params,
  }: RunWorkflowOptions): Promise<void> {
    const admission = await this.#runtime.executions.admit({
      executionId,
      workflowId,
      params: { ...params, deploymentId: this.deploymentId },
      context: new Map(),
    });
    if (admission.status === "accepted") return;
    if (
      admission.status === "rejected" &&
      admission.code !== "EXECUTION_ID_CONFLICT"
    ) {
      throw new ExecutionAdmissionError(admission.code, admission.message);
    }

    const record = await this.#runtime.executions.get(executionId);
    if (!record) {
      throw new Error(`Execution ${executionId} has no record`);
    }
    const deploymentId = record.params?.deploymentId;
    if (
      record.workflowId !== workflowId ||
      deploymentId !== this.deploymentId
    ) {
      throw new Error(
        `Execution ${executionId} is bound to deployment ${String(deploymentId)} workflow ${record.workflowId}, not deployment ${this.deploymentId} workflow ${workflowId}`,
      );
    }
    // A failed execution never runs again. The next run plans from persisted
    // state and skips the resources that already converged.
    if (record.outcome?.status === "failed") {
      throw new Error(
        `Execution ${executionId} failed and cannot run again. Run ${workflowId} with a new execution ID. ${record.outcome.error.message}`,
        { cause: record.outcome.error },
      );
    }
  }

  close(): void {
    if (this.#running) {
      throw new Error(
        "Cannot close NodeDurableRuntime while a workflow is running",
      );
    }
    this.#database.close();
  }
}

/**
 * Runs `fn` with a Node runtime for the deployment, creating one when the
 * caller did not supply a runtime and closing it again afterwards. A supplied
 * runtime stays open: its lifecycle belongs to the caller.
 */
export async function withRuntime<T>(
  opts: {
    deployment?: DeploymentIdentity;
    runtime?: NodeDurableRuntime;
    databasePath?: string;
  },
  fn: (runtime: NodeDurableRuntime) => Promise<T>,
): Promise<T> {
  if (opts.runtime && opts.databasePath) {
    throw new Error(
      "Pass either runtime or databasePath, not both: a runtime already owns its database",
    );
  }
  if (!opts.runtime && !opts.deployment) {
    throw new Error("Pass either runtime or deployment");
  }
  if (
    opts.runtime &&
    opts.deployment &&
    opts.runtime.deploymentId !== resolveDeploymentId(opts.deployment)
  ) {
    throw new Error(
      `The runtime belongs to deployment ${opts.runtime.deploymentId}, not ${resolveDeploymentId(opts.deployment)}`,
    );
  }
  const runtime =
    opts.runtime ??
    new NodeDurableRuntime({
      deployment: opts.deployment!,
      databasePath: opts.databasePath,
    });
  try {
    return await fn(runtime);
  } finally {
    if (!opts.runtime) runtime.close();
  }
}
