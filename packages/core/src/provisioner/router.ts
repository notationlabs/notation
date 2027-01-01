import { createWorkflowRouter, workflow } from "@notation/durable";
import {
  DEFAULT_MAX_OPERATION_ATTEMPTS,
  type RunApproval,
  type Overrides,
  type RunReporter,
  type ReconcilerEventEmitter,
  type ResourceAnswerer,
  type ResourceRegistry,
} from "@notation/reconciler";
import * as durable from "@notation/reconciler/durable";
import type { BaseResource } from "@notation/resource";
import { checkStateAccounts, type ProviderAccount } from "./prepare-app";
import { parseDeploymentId } from "src/config/deployment";
import {
  loadStateProviderRegistry,
  mergeResourceRegistries,
  projectAwsSession,
} from "./resource-registry";

/**
 * What the host gives the router. None of it is saved with an execution, so
 * the host must give the same resources to each delivery of an execution.
 *
 * The host must add `deploymentId` to the params when it admits an
 * execution. `NodeDurableRuntime.run` does this.
 */
export type NotationRouterOptions = {
  resources: BaseResource[];
  accounts?: ProviderAccount[];
  state: durable.DurableStateBackend;
  /**
   * The lease on the deployment hold that this process keeps for the
   * execution, from `keepDeploymentHold`. Each workflow throws if the lease
   * belongs to another execution or deployment, so the router runs only the
   * execution that the lease belongs to.
   */
  lease: durable.DeploymentHoldLease;
  /** Extra classes for deleting orphans. */
  registry?: ResourceRegistry;
  emit?: ReconcilerEventEmitter;
  /** Answers the requests of a `create`. Without it, they are declined. */
  answer?: ResourceAnswerer;
  reporter?: RunReporter;
};

/**
 * The options of one run. They are saved with a new execution, and each
 * delivery of the execution uses the saved values. An option that is not set
 * gets its value from `RUN_OPTION_DEFAULTS`.
 */
export type NotationRunOptions = {
  /** Omit to refuse any loss. "all" approves every loss, including drift. */
  approval?: RunApproval;
  dryRun?: boolean;
  maxOperationAttempts?: number;
  /** How many resources the run may change at once. */
  concurrency?: number;
  /** The AWS account and region that the user confirmed for the stage. */
  confirmTarget?: string;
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
  concurrency: durable.DEFAULT_CONCURRENCY,
};

type ResolvedRunOptions = Required<
  Omit<NotationRunOptions, "approval" | "confirmTarget">
> &
  Pick<NotationRunOptions, "approval" | "confirmTarget">;

/**
 * Fills in the run options that are not set with their default values.
 * `approval` and `confirmTarget` have no default.
 */
export function resolveRunOptions(
  options: NotationRunOptions,
): ResolvedRunOptions {
  return {
    ...(options.approval !== undefined ? { approval: options.approval } : {}),
    dryRun: options.dryRun ?? RUN_OPTION_DEFAULTS.dryRun,
    maxOperationAttempts:
      options.maxOperationAttempts ?? RUN_OPTION_DEFAULTS.maxOperationAttempts,
    concurrency: options.concurrency ?? RUN_OPTION_DEFAULTS.concurrency,
    confirmTarget: options.confirmTarget,
  };
}

export type ResolvedDeployRunOptions = ResolvedRunOptions & {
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
  accounts,
  state,
  lease,
  registry,
  emit = () => {},
  answer,
  reporter,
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
    if (accounts) {
      await checkStateAccounts(accounts, resources, providerRegistry);
    }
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
        lease,
        registry: fullRegistry,
        aws: projectAwsSession,
        emit,
        answer,
        reporter,
        accounts,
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
        lease,
        registry: fullRegistry,
        aws: projectAwsSession,
        emit,
        reporter,
        accounts,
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
