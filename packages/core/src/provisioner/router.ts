import { createWorkflowRouter, workflow } from "@notation/durable";
import {
  DEFAULT_MAX_OPERATION_ATTEMPTS,
  type Overrides,
  type ReconcilerEventEmitter,
  type ResourceRegistry,
} from "@notation/reconciler";
import * as durable from "@notation/reconciler/durable";
import type { BaseResource } from "@notation/resource";
import { parseDeploymentId } from "src/config/deployment";
import {
  loadStateProviderRegistry,
  mergeResourceRegistries,
} from "./resource-registry";

/**
 * What the host gives the router. None of it is saved with an execution, so
 * a host that resumes an execution must give the same resources.
 */
export type NotationRouterOptions = {
  resources: BaseResource[];
  state: durable.DurableStateBackend;
  /** Extra classes for deleting orphans. */
  registry?: ResourceRegistry;
  emit?: ReconcilerEventEmitter;
};

/**
 * The options of one run. They are saved with the execution, and a resume
 * reads them from the execution record. An option that is not set gets its
 * value from `RUN_OPTION_DEFAULTS`.
 */
export type RunOptions = {
  dryRun?: boolean;
  maxOperationAttempts?: number;
};

export type DeployRunOptions = RunOptions & {
  driftDetection?: boolean;
  /**
   * The replaces and credentials that the user asked for, without the values
   * of the credentials.
   */
  overrides?: Overrides;
};

// The workflows pass these values to the reconciler, so the reconciler's own
// fallbacks are not used.
const RUN_OPTION_DEFAULTS = {
  dryRun: false,
  driftDetection: true,
  maxOperationAttempts: DEFAULT_MAX_OPERATION_ATTEMPTS,
};

/** Fills in the run options that are not set with their default values. */
export function resolveRunOptions(options: RunOptions): Required<RunOptions> {
  return {
    dryRun: options.dryRun ?? RUN_OPTION_DEFAULTS.dryRun,
    maxOperationAttempts:
      options.maxOperationAttempts ?? RUN_OPTION_DEFAULTS.maxOperationAttempts,
  };
}

/**
 * Fills in the deploy run options that are not set with their default
 * values. Overrides have no default.
 */
export function resolveDeployRunOptions(
  options: DeployRunOptions,
): Required<RunOptions> & { driftDetection: boolean; overrides?: Overrides } {
  return {
    ...resolveRunOptions(options),
    driftDetection: options.driftDetection ?? RUN_OPTION_DEFAULTS.driftDetection,
    overrides: options.overrides,
  };
}

// The runtime adds `deploymentId` to the params when it admits an execution.
type Deployed<Params> = Params & { deploymentId: string };

/** The deploy and destroy workflows, keyed by workflow ID. */
export function createNotationRouter({
  resources,
  state,
  registry,
  emit = () => {},
}: NotationRouterOptions) {
  // Loads the classes of the state providers and adds the host's classes.
  async function* loadRegistry(step: durable.DurableStep) {
    const providerRegistry = yield* loadStateProviderRegistry(
      step,
      state,
      resources,
      emit,
    );
    return mergeResourceRegistries(providerRegistry, registry);
  }

  return createWorkflowRouter({
    deploy: workflow(async function* (step, event) {
      const params = (event.params ?? {}) as Partial<
        Deployed<DeployRunOptions>
      >;
      const { app, stage } = assertDeployment(params.deploymentId, state);
      // An execution that was admitted without resolved options, for example
      // one that started before options were saved, runs with the defaults.
      const options = resolveDeployRunOptions(params);
      const fullRegistry = yield* loadRegistry(step);
      yield* durable.deploy(step, {
        executionId: event.executionId,
        resources,
        state,
        registry: fullRegistry,
        emit,
        ...options,
        app,
        stage,
      });
    }),
    destroy: workflow(async function* (step, event) {
      const params = (event.params ?? {}) as Partial<Deployed<RunOptions>>;
      assertDeployment(params.deploymentId, state);
      const options = resolveRunOptions(params);
      const fullRegistry = yield* loadRegistry(step);
      yield* durable.destroy(step, {
        executionId: event.executionId,
        resources,
        state,
        registry: fullRegistry,
        emit,
        ...options,
      });
    }),
  });
}

export type NotationRouter = ReturnType<typeof createNotationRouter>;

/**
 * Throws if the execution belongs to another deployment than the state
 * backend, so that an execution never writes into another deployment's state.
 */
function assertDeployment(
  deploymentId: string | undefined,
  state: durable.DurableStateBackend,
) {
  if (deploymentId !== state.deploymentId) {
    throw new Error(
      `Execution belongs to deployment ${deploymentId}, but the router's state belongs to ${state.deploymentId}`,
    );
  }
  const deployment = parseDeploymentId(deploymentId);
  if (!deployment) {
    throw new Error(`Deployment ID ${deploymentId} is not valid`);
  }
  return deployment;
}

/**
 * Throws if a resume passes a run option that differs from the one that the
 * execution started with. A resume runs with the saved options, so a
 * different value would be ignored without this check. An option that the
 * resume does not pass is not checked. An option that is missing from the
 * saved params counts as its default value, because the workflow runs with
 * the default. Overrides are checked by `assertSameOverrides`.
 */
export function assertSameRunOptions(
  executionId: string,
  saved: Record<string, unknown>,
  given: DeployRunOptions,
): void {
  const started: Record<string, unknown> = resolveDeployRunOptions(
    saved as DeployRunOptions,
  );
  for (const [name, value] of Object.entries(given)) {
    if (name === "overrides" || value === undefined) continue;
    if (started[name] === value) continue;
    throw new Error(
      `Execution ${executionId} was started with ${name} ${String(started[name])}, not ${String(value)}. Resume it with the same options.`,
    );
  }
}
