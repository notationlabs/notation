import { EventEmitter } from "node:events";
import fs from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import {
  ExecutionDispatcher,
  WorkflowCancelledError,
  WorkflowRunner,
  createExecutionObserver,
  type ExecutionRecord,
  type PrunedExecutionRecord,
  type WorkflowInvoker,
  type WorkflowRouter,
} from "@notation/durable/runtime";
import { SqliteRuntime, createSqliteDb } from "@notation/durable/sqlite/node";
import {
  connectRemoteRuntime,
  type RemoteStoreRuntime,
} from "@notation/durable/remote";
import { DurableStateBackend } from "@notation/reconciler/durable";
import { recordSecretValue } from "@notation/utils";
import {
  collectResourceGraph,
  declareDetached,
  StatelessSecret,
  deployLookup,
  resolveOutputRefs,
  type DurableValue,
} from "@notation/resource";
import { isStatelessChange, statelessRun } from "@notation/reconciler";
import {
  stateOrigin,
  stateToken,
  stateTokenRef,
  type RemoteStateStore,
  type ManagedStateStore,
} from "src/config/config";
import type { StoreClient } from "@notation/durable/runtime";
import pino, { type Logger } from "pino";
import { filePaths } from "src/utils/paths";
import {
  resolveDeploymentId,
  type Deployment,
  type DeploymentIdentity,
} from "src/config/deployment";
import { ExecutionAdmissionError } from "@notation/durable";
import { checkLocalCopy } from "./local-copy";

function resolveDatabasePath(): string {
  return process.env.NOTATION_DATABASE_PATH ?? filePaths.database();
}

export type NodeDurableRuntimeOptions = {
  deployment: Pick<Deployment, "app" | "stage" | "state">;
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
  /** Saved with the new execution, and given to each delivery of it. */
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
  readonly clock: () => number;
  readonly #isShared: boolean;
  readonly #connection: ReturnType<typeof createSqliteDb> | RemoteStoreRuntime;
  readonly #runtime: SqliteRuntime | RemoteStoreRuntime;
  readonly #logger: Logger;
  readonly #leaseDuration: number | undefined;
  #running = false;

  static async open(opts: NodeDurableRuntimeOptions, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const { state } = opts.deployment;

    if (state === false) {
      throw new Error("Cannot open a runtime with state: false");
    }

    if (state === undefined || state === "sqlite") {
      return new NodeDurableRuntime(opts);
    }

    if (!state.url) {
      throw new Error(
        "State store has no URL. Run notation state deploy first.",
      );
    }

    if (opts.databasePath !== undefined) {
      throw new Error("Cannot use databasePath with remote state");
    }

    const token = await loadStateToken(opts.deployment, state);

    return this.connect(opts, state.url, token, { signal });
  }

  /**
   * Opens a runtime on a managed store whose URL isn't in the config yet, or
   * returns undefined if the store doesn't exist. Creates nothing. Throws if
   * the lookup fails, because the store could still exist.
   */
  static async findStore(
    { app, stage }: DeploymentIdentity,
    store: ManagedStateStore,
  ): Promise<NodeDurableRuntime | undefined> {
    const found = await this.locateStore({ app, stage }, store);
    if (!found) return undefined;
    return this.connect(
      { deployment: { app, stage, state: store } },
      found.url,
      found.token,
    );
  }

  /**
   * The address and the token of a managed store whose URL isn't in the config
   * yet, or undefined if the store doesn't exist. Creates nothing.
   */
  static async locateStore(
    { app, stage }: DeploymentIdentity,
    store: ManagedStateStore,
  ): Promise<{ url: string; token: string } | undefined> {
    const run = statelessRun({ app, stage });
    const target = declareDetached(() => store.declare({ app }));
    const found = await run.read(store.name, () => target.read());
    if (!found) return undefined;
    if (!found.enabled) {
      throw new Error(
        "The state store endpoint is disabled. Run notation state deploy to enable it.",
      );
    }
    const token = stateToken(await run.credential(stateTokenRef(store)));
    return { url: stateOrigin(found.url), token };
  }

  static async deployStore(
    { app, stage }: DeploymentIdentity,
    store: ManagedStateStore,
    command: "deploy" | "state deploy",
    /** Called before each change, including the first save of the token. */
    onChange: () => void = () => {},
  ) {
    const scope = { app, stage };
    const run = statelessRun(scope);
    const ref = stateTokenRef(store);
    const token = async () => stateToken(await run.credential(ref));
    const opts = { deployment: { ...scope, state: store } };
    const target = declareDetached(() => store.declare({ app }));
    const found = await run.read(store.name, () => target.read());
    const current = found && stateOrigin(found.url);
    if (store.url && stateOrigin(store.url) !== current) {
      throw new Error(
        "The configured state URL does not match a deployed store. Refusing to replace it.",
      );
    }
    if (found && !found.enabled) {
      if (store.url)
        throw new Error(
          "The pinned state store is disabled. Restore its endpoint before deploying.",
        );
      if (command === "deploy")
        throw new Error(
          "The state store endpoint is disabled. Run notation state deploy to enable it.",
        );
      await token();
    } else if (current) {
      if (command === "deploy") {
        const accepted = await token();
        const runtime = await this.connect(opts, current, accepted);
        return { url: current, runtime, getToken: () => accepted };
      }
      // Check the token before the upgrade. The store can be an older one.
      const runtime = await this.connect(opts, current, await token(), {
        phase: "before upgrade",
      });
      runtime.close();
    }

    if (!found && !(store.token instanceof StatelessSecret)) await token();
    let endpoint!: ReturnType<ManagedStateStore["declare"]>;
    const graph = await collectResourceGraph(
      () => {
        endpoint = store.declare({ app, expect: found ?? null });
      },
      { mode: "stateless", scope },
    );
    if (!graph.resources.includes(endpoint.url.resource)) {
      throw new Error("The state URL must be an output of the service graph");
    }
    await run.deploy(graph.resources, (event) => {
      if (isStatelessChange(event)) onChange();
    });
    const url = stateOrigin(resolveOutputRefs(endpoint.url, deployLookup));

    if (current && url !== current) {
      throw new Error("The state store URL changed during deployment");
    }

    const accepted = await token();
    const runtime = await this.connect(opts, url, accepted, {
      phase: "after deploy",
    });
    return { url, runtime, getToken: () => accepted };
  }

  private static async connect(
    opts: NodeDurableRuntimeOptions,
    origin: string,
    token: string,
    {
      signal,
      phase,
    }: { signal?: AbortSignal; phase?: "before upgrade" | "after deploy" } = {},
  ) {
    recordSecretValue(token);
    const { url, locked } = storeAddress(opts.deployment, origin);

    // A newly deployed Worker can serve HTTP before it accepts WebSockets,
    // and an older version can still answer. Durable handles reconnects only
    // after the first handshake succeeds.
    const address = phase === "before upgrade" ? url : locked;
    const deadline = Date.now() + (phase === "after deploy" ? 90_000 : 7000);
    for (let attempt = 0; ; attempt++) {
      let remote: RemoteStoreRuntime;

      try {
        remote = await connectRemoteRuntime({ url: address, token });
      } catch (error) {
        const remaining = deadline - Date.now();
        if (
          !signal?.aborted &&
          address === locked &&
          (phase !== "after deploy" || remaining <= 0)
        ) {
          await assertChecksLock(
            url,
            locked,
            token,
            opts.deployment.state,
            signal,
          );
        }
        if (remaining <= 0) throw error;

        await sleep(Math.min(remaining, 1000 * 2 ** attempt, 5000), undefined, {
          signal,
        });
        continue;
      }

      if (signal?.aborted) {
        remote.close();
        throw signal.reason;
      }

      return new NodeDurableRuntime(opts, remote);
    }
  }

  constructor(opts: NodeDurableRuntimeOptions, remote?: RemoteStoreRuntime) {
    this.deployment = opts.deployment;
    this.deploymentId = resolveDeploymentId(opts.deployment);
    this.#logger = opts.logger ?? pino({ level: "silent" });
    this.#leaseDuration = opts.leaseDuration;

    this.#isShared = remote !== undefined;
    if (remote) {
      this.#connection = this.#runtime = remote;
    } else {
      if (
        opts.deployment.state !== undefined &&
        opts.deployment.state !== "sqlite"
      ) {
        throw new Error(
          "Use NodeDurableRuntime.open() when deployment.state is set",
        );
      }

      const database = createSqliteDb({
        path: opts.databasePath ?? resolveDatabasePath(),
      });
      this.#connection = database;
      this.#runtime = new SqliteRuntime(database);
    }
    this.storeClient = this.#runtime.stores;
    this.clock = this.#runtime.clock;
    this.state = new DurableStateBackend(
      this.#runtime.stores,
      this.deploymentId,
      this.#isShared ? () => this.checkLocalCopy() : undefined,
    );
  }

  /** Checks that a shared store isn't used for a stage of the local database. */
  async checkLocalCopy(): Promise<void> {
    const databasePath = resolveDatabasePath();
    if (!this.#isShared || !fs.existsSync(databasePath)) return;
    const { app, stage } = this.deployment;
    const local = new NodeDurableRuntime({
      deployment: { app, stage, state: "sqlite" },
      databasePath,
    });
    try {
      await checkLocalCopy(this.deploymentId, this.state, {
        databasePath,
        values: () => local.state.values(),
      });
    } finally {
      local.close();
    }
  }

  /**
   * Runs one execution until it ends and returns its result. The dispatcher
   * delivers only this execution, so this process never runs another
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
    // The durable runtime parks an execution that diverges, so it never ends.
    const diverged = new AbortController();
    const invoker: WorkflowInvoker = {
      workflowEndEmitter: new EventEmitter(),
      deliver: async (event, { lease, signal }) => {
        const outcome = await runner.run(event, {
          lease,
          signal,
          logger: this.#logger,
        });
        if (outcome.status === "diverged") {
          diverged.abort(
            new Error(
              `Execution ${opts.executionId} stopped, because it did not repeat its recorded steps when it resumed: ${outcome.message}. This is a bug in the workflow. Run ${opts.workflowId} again with a new execution ID.`,
            ),
          );
        }
        return outcome;
      },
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
      // claims a due execution at once and would deliver an existing
      // execution with this ID before admission rejects it.
      await this.#admit(opts);
      dispatcher.start();
      const outcome = await createExecutionObserver(this.#runtime.executions, {
        notifier: invoker.workflowEndEmitter,
      }).wait(opts.executionId, { signal: diverged.signal });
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
        case "pruned":
          throw new Error(
            `The result of execution ${opts.executionId} was deleted before it could be read`,
          );
        case "timed-out":
          // Unreachable: the wait has no timeout.
          throw new Error(`Timed out waiting for ${opts.executionId}`);
      }
    } finally {
      await dispatcher.stop();
      this.#running = false;
    }
  }

  /**
   * Reads the execution record, for reporting on a run. A pruned execution
   * has only its ID, its workflow and how it ended.
   */
  execution(
    executionId: string,
  ): Promise<ExecutionRecord | PrunedExecutionRecord | undefined> {
    return this.#runtime.executions.get(executionId);
  }

  /**
   * Admits a new execution. An ID that already names an execution is
   * rejected rather than resumed, so a run never replays recorded steps
   * against a deployment that has changed since they ran.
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
    throw new ExecutionAdmissionError(
      "EXECUTION_ID_CONFLICT",
      `Execution ${executionId} already exists, and an execution runs only once. Run ${workflowId} with a new execution ID.`,
    );
  }

  close(): void {
    if (this.#running) {
      throw new Error(
        "Cannot close NodeDurableRuntime while a workflow is running",
      );
    }

    this.#connection.close();
  }
}

/** Loads the token of a shared store from its credential source. */
export async function loadStateToken(
  { app, stage }: DeploymentIdentity,
  state: RemoteStateStore,
): Promise<string> {
  return stateToken(
    await statelessRun({ app, stage }).credential(stateTokenRef(state)),
  );
}

/**
 * The addresses of a deployment in a shared store. A store that doesn't check
 * the lock on each write refuses a connection to `locked`. The client also
 * reconnects to it, so an older version of the store that somebody deploys
 * later gets no writes.
 */
function storeAddress(deployment: DeploymentIdentity, origin: string) {
  const id = encodeURIComponent(resolveDeploymentId(deployment));
  const { href: url } = new URL(id, origin);
  return { url, locked: `${url}/locked` };
}

/** Throws when the store accepts the token, but not a connection to `locked`. */
async function assertChecksLock(
  url: string,
  locked: string,
  token: string,
  state: Deployment["state"],
  caller?: AbortSignal,
) {
  // A stalled diagnostic request must not prevent the next handshake.
  const timeout = AbortSignal.timeout(1000);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  const status = async (address: string) => {
    const headers = { Authorization: `Bearer ${token}` };
    const reply = await fetch(address, { headers, redirect: "manual", signal });
    await reply.body?.cancel();
    return reply.status;
  };
  const [plain, checked] = await Promise.all([
    status(url),
    status(locked),
  ]).catch(() => []);
  // An old store rejects the extra path segment (400) or asks for a
  // WebSocket on both paths (426). A temporary failure proves neither.
  if (plain !== 426 || (checked !== 400 && checked !== 426)) return;
  const action =
    typeof state === "object" && "declare" in state
      ? "Update @notation/cloudflare and run notation state deploy (add --live with the Blood CLI)."
      : "Ask the store operator to upgrade the coordinator.";
  throw new Error(
    `The state store is too old for this version of Notation. Let active deploys in all stages finish. ${action}`,
  );
}

/**
 * Runs `fn` with a Node runtime for the deployment, creating one when the
 * caller did not supply a runtime and closing it again afterwards. A supplied
 * runtime stays open: its lifecycle belongs to the caller.
 */
export async function withRuntime<T>(
  opts: {
    deployment?: NodeDurableRuntimeOptions["deployment"];
    signal?: AbortSignal;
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
    (await NodeDurableRuntime.open(
      {
        deployment: opts.deployment!,
        databasePath: opts.databasePath,
      },
      opts.signal,
    ));
  try {
    return await fn(runtime);
  } finally {
    if (!opts.runtime) runtime.close();
  }
}
