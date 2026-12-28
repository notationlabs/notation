import {
  createLoggerReconcilerSubscriber,
  createPlan,
  type Plan,
  type ReconcilerEventEmitter,
  type Overrides,
  type ResourceRegistry,
} from "@notation/reconciler";
import { MemoryStateBackend, type StateBackend } from "@notation/state";
import { resolveDeploymentId, type Deployment } from "src/config/deployment";
import { prepareApp, type PreparedApp } from "../prepare-app";
import {
  loadPlanProviderRegistry,
  mergeResourceRegistries,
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
};

export async function planApp({
  deployment: input,
  // Defaulted in one place: the reconciler's drift gate treats absent as on.
  driftDetection,
  maxOperationAttempts,
  registry,
  runtime: suppliedRuntime,
  databasePath,
  emit = createLoggerReconcilerSubscriber(),
  overrides,
}: PlanAppOptions): Promise<AppPlan> {
  const { deployment, resources } = await prepareApp(input, "plan");
  const plan = async (state: StateBackend, deploymentId: string) => {
    const providerRegistry = await loadPlanProviderRegistry(
      state,
      resources,
      emit,
    );
    return createPlan({
      resources,
      state,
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
      return await plan(runtime.state, runtime.deploymentId);
    } finally {
      runtime.close();
    }
  }
  return withRuntime(
    { deployment, runtime: suppliedRuntime, databasePath },
    (runtime) => plan(runtime.state, runtime.deploymentId),
  );
}
