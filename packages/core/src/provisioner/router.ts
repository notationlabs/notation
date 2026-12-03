import { createWorkflowRouter, workflow } from "@notation/durable";
import {
  DEFAULT_MAX_OPERATION_ATTEMPTS,
  formatOverrides,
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
 *
 * The host must add `deploymentId` to the params when it admits an
 * execution. `NodeDurableRuntime.run` does this.
 */
export type NotationRouterOptions = {
  resources: BaseResource[];
  state: durable.DurableStateBackend;
  /** Extra classes for deleting orphans. */
  registry?: ResourceRegistry;
  emit?: ReconcilerEventEmitter;
};

/**
 * The options of one run. They are saved with a new execution. A resume uses
 * the saved values, and fails if a value that it passes differs from the
 * saved one. An option that is not set gets its value from
 * `RUN_OPTION_DEFAULTS`.
 */
export type NotationRunOptions = {
  dryRun?: boolean;
  maxOperationAttempts?: number;
};

export type DeployRunOptions = NotationRunOptions & {
  driftDetection?: boolean;
  /**
   * The replaces and credentials that the user asked for. They are saved
   * without the values of the credentials.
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
export function resolveRunOptions(
  options: NotationRunOptions,
): Required<NotationRunOptions> {
  return {
    dryRun: options.dryRun ?? RUN_OPTION_DEFAULTS.dryRun,
    maxOperationAttempts:
      options.maxOperationAttempts ?? RUN_OPTION_DEFAULTS.maxOperationAttempts,
  };
}

export type ResolvedDeployRunOptions = Required<NotationRunOptions> & {
  driftDetection: boolean;
  overrides?: Overrides;
};

/**
 * Fills in the deploy run options that are not set with their default
 * values. Overrides have no default.
 */
export function resolveDeployRunOptions(
  options: DeployRunOptions,
): ResolvedDeployRunOptions {
  return {
    ...resolveRunOptions(options),
    driftDetection:
      options.driftDetection ?? RUN_OPTION_DEFAULTS.driftDetection,
    overrides: options.overrides,
  };
}

// The host adds `deploymentId` to the params when it admits an execution.
type WithDeploymentId<Params> = Params & { deploymentId: string };

/**
 * The deploy and destroy workflows, keyed by workflow ID. The host must add
 * `deploymentId` to the params when it admits an execution, as
 * `NodeDurableRuntime.run` does. Each workflow throws if the params have no
 * `deploymentId`, or if it is not the deployment of `state`.
 */
export function createNotationRouter({
  resources,
  state,
  registry,
  emit = () => {},
}: NotationRouterOptions) {
  const deployment = parseDeploymentId(state.deploymentId);
  if (!deployment) {
    throw new Error(`Deployment ID ${state.deploymentId} is not valid`);
  }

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
        WithDeploymentId<DeployRunOptions>
      >;
      assertDeployment(params.deploymentId, state.deploymentId);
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
        app: deployment.app,
        stage: deployment.stage,
      });
    }),
    destroy: workflow(async function* (step, event) {
      const params = (event.params ?? {}) as Partial<
        WithDeploymentId<NotationRunOptions>
      >;
      assertDeployment(params.deploymentId, state.deploymentId);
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
  stateDeploymentId: string,
) {
  if (deploymentId === undefined) {
    throw new Error(
      "Execution has no deploymentId in its params. The host must add deploymentId to the params when it admits the execution.",
    );
  }
  if (deploymentId !== stateDeploymentId) {
    throw new Error(
      `Execution belongs to deployment ${deploymentId}, but the router's state belongs to ${stateDeploymentId}`,
    );
  }
}

/**
 * Throws if a resume passes a run option or overrides that differ from the
 * ones that the execution started with. A resume runs with the saved values,
 * so a different value would be ignored without this check. A value that the
 * resume does not pass is not checked. A run option that is missing from the
 * saved params counts as its default value, because the workflow runs with
 * the default.
 */
export function assertResumable(
  executionId: string,
  saved: Record<string, unknown>,
  given: DeployRunOptions,
): void {
  assertSameOverrides(
    executionId,
    saved.overrides as Overrides | undefined,
    given.overrides,
  );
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

function assertSameOverrides(
  executionId: string,
  saved: Overrides | undefined,
  given: Overrides | undefined,
): void {
  if (given === undefined) return;
  const started = formatOverrides(saved);
  if (formatOverrides(given) === started) return;
  throw new Error(
    started
      ? `Execution ${executionId} was started with ${started}. Leave out --replace and --credential, or pass the same flags.`
      : `Execution ${executionId} was started without --replace or --credential. Leave out --replace, --override-loss-protection and --credential.`,
  );
}
