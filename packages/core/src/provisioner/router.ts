import { createWorkflowRouter, workflow } from "@notation/durable";
import type {
  Overrides,
  ReconcilerEventEmitter,
  ResourceRegistry,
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
 * reads them from the execution record.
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
      const fullRegistry = yield* loadRegistry(step);
      yield* durable.deploy(step, {
        executionId: event.executionId,
        resources,
        state,
        registry: fullRegistry,
        emit,
        dryRun: params.dryRun,
        driftDetection: params.driftDetection,
        maxOperationAttempts: params.maxOperationAttempts,
        overrides: params.overrides,
        app,
        stage,
      });
    }),
    destroy: workflow(async function* (step, event) {
      const params = (event.params ?? {}) as Partial<Deployed<RunOptions>>;
      assertDeployment(params.deploymentId, state);
      const fullRegistry = yield* loadRegistry(step);
      yield* durable.destroy(step, {
        executionId: event.executionId,
        resources,
        state,
        registry: fullRegistry,
        emit,
        dryRun: params.dryRun,
        maxOperationAttempts: params.maxOperationAttempts,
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
 * resume does not pass is not checked. Overrides are checked by
 * `assertSameOverrides`.
 */
export function assertSameRunOptions(
  executionId: string,
  saved: Record<string, unknown>,
  given: DeployRunOptions,
): void {
  for (const [name, value] of Object.entries(given)) {
    if (name === "overrides" || value === undefined) continue;
    if (saved[name] === value) continue;
    throw new Error(
      `Execution ${executionId} was started with ${name} ${String(saved[name] ?? "unset")}, not ${String(value)}. Resume it with the same options.`,
    );
  }
}

/**
 * Removes the options that are undefined, because params are saved as
 * durable values.
 */
export function runParams(
  options: DeployRunOptions,
): Record<string, NonNullable<DeployRunOptions[keyof DeployRunOptions]>> {
  return Object.fromEntries(
    Object.entries(options).filter(([, value]) => value !== undefined),
  );
}
