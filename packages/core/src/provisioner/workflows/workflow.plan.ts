import {
  createLoggerReconcilerSubscriber,
  createPlan,
  reviewChanges,
  type Approval,
  type CreatePlanOptions,
  type Plan,
  type ReconcilerEventEmitter,
  type Overrides,
  type ResourceRegistry,
} from "@notation/reconciler";
import { MemoryStateBackend, type StateBackend } from "@notation/state";
import { resolveDeploymentId, type Deployment } from "src/config/deployment";
import {
  checkStateAccounts,
  prepareApp,
  type PreparedApp,
} from "../prepare-app";
import {
  loadPlanProviderRegistry,
  mergeResourceRegistries,
  projectAwsSession,
} from "../resource-registry";
import { NodeDurableRuntime, withRuntime } from "../durable-runtime";

export type { Plan, PlanNode, PlanDecision } from "@notation/reconciler";

export type AppPlan = Plan & {
  /** The name of the state store in the config, if it doesn't exist yet. */
  missingStore?: string;
};

export type PlanAppOptions = {
  deployment: Deployment | PreparedApp;
  driftDetection?: boolean;
  maxOperationAttempts?: number;
  registry?: ResourceRegistry;
  runtime?: NodeDurableRuntime;
  databasePath?: string;
  emit?: ReconcilerEventEmitter;
  /** The replaces and credentials to plan, as deploy would make them. */
  overrides?: Overrides;
  /** The AWS account and region that the user confirmed for the stage. */
  confirmTarget?: string;
};

export type ReviewAppOptions = Omit<
  PlanAppOptions,
  "deployment" | "driftDetection"
> & { deployment: PreparedApp };
export type AppReview = AppPlan & { approval: Approval };

export async function reviewApp(options: ReviewAppOptions): Promise<AppReview> {
  const { deployment: prepared } = options;
  const { command, accounts } = prepared;
  if (command === "plan" || prepared.deployment.state === false) {
    throw new Error(
      "Review requires an app prepared for a stateful deploy or destroy.",
    );
  }
  return withPlanState(options, prepared, async (input) => {
    const { plan, approval } = await reviewChanges(command, {
      ...input,
      accounts,
    });
    return { ...plan, approval };
  });
}

export async function planApp(options: PlanAppOptions): Promise<AppPlan> {
  const prepared = await prepareApp(options.deployment, "plan");
  return withPlanState(options, prepared, createPlan);
}

async function withPlanState<T extends Plan>(
  {
    driftDetection,
    maxOperationAttempts,
    registry,
    runtime: suppliedRuntime,
    databasePath,
    emit = createLoggerReconcilerSubscriber(),
    overrides,
    confirmTarget,
  }: PlanAppOptions,
  { deployment, resources, command, accounts }: PreparedApp,
  build: (options: CreatePlanOptions & { deploymentId: string }) => Promise<T>,
): Promise<T & { missingStore?: string }> {
  const plan = async (state: StateBackend, deploymentId: string) => {
    const providerRegistry = await loadPlanProviderRegistry(
      state,
      resources,
      emit,
    );
    if (command !== "plan") {
      await checkStateAccounts(accounts, resources, providerRegistry);
    }
    return build({
      resources,
      state,
      aws: projectAwsSession,
      confirmTarget,
      driftDetection,
      emit,
      maxOperationAttempts,
      registry: mergeResourceRegistries(providerRegistry, registry),
      overrides,
      deploymentId,
      app: deployment.app,
      stage: deployment.stage,
    });
  };

  const { state } = deployment;
  if (
    !suppliedRuntime &&
    typeof state === "object" &&
    "declare" in state &&
    !state.url
  ) {
    const runtime = await NodeDurableRuntime.findStore(deployment, state);
    if (!runtime) {
      const result = await plan(
        new MemoryStateBackend(),
        resolveDeploymentId(deployment),
      );
      return { ...result, missingStore: state.name };
    }
    try {
      await runtime.checkLocalCopy();
      return await plan(runtime.state, runtime.deploymentId);
    } finally {
      runtime.close();
    }
  }
  return withRuntime(
    { deployment, runtime: suppliedRuntime, databasePath },
    async (runtime) => {
      await runtime.checkLocalCopy();
      return plan(runtime.state, runtime.deploymentId);
    },
  );
}
