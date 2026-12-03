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
  return createWorkflowRouter({
    deploy: workflow(async function* (step, event) {
      const params = event.params as Deployed<DeployRunOptions>;
      const { app, stage } = readDeployment(params.deploymentId, state);
      const providerRegistry = yield* loadStateProviderRegistry(
        step,
        state,
        resources,
        emit,
      );
      yield* durable.deploy(step, {
        executionId: event.executionId,
        resources,
        state,
        registry: mergeResourceRegistries(providerRegistry, registry),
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
      const params = event.params as Deployed<RunOptions>;
      readDeployment(params.deploymentId, state);
      const providerRegistry = yield* loadStateProviderRegistry(
        step,
        state,
        resources,
        emit,
      );
      yield* durable.destroy(step, {
        executionId: event.executionId,
        resources,
        state,
        registry: mergeResourceRegistries(providerRegistry, registry),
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
function readDeployment(
  deploymentId: string,
  state: durable.DurableStateBackend,
) {
  const deployment = parseDeploymentId(deploymentId);
  if (!deployment || deploymentId !== state.deploymentId) {
    throw new Error(
      `Execution belongs to deployment ${deploymentId}, but the router's state belongs to ${state.deploymentId}`,
    );
  }
  return deployment;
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
