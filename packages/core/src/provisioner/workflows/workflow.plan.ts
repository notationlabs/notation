import {
  createLoggerReconcilerSubscriber,
  createPlan,
  type Plan,
  type ReconcilerEventEmitter,
  type Overrides,
  type ResourceRegistry,
} from "@notation/reconciler";
import type { Deployment } from "src/config/deployment";
import { prepareApp, type PreparedApp } from "../prepare-app";
import {
  loadPlanProviderRegistry,
  mergeResourceRegistries,
} from "../resource-registry";
import { withRuntime, type NodeDurableRuntime } from "../durable-runtime";

export type { Plan, PlanNode, PlanDecision } from "@notation/reconciler";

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
}: PlanAppOptions): Promise<Plan> {
  const { deployment, resources } = await prepareApp(input, "plan");
  return withRuntime(
    { deployment, runtime: suppliedRuntime, databasePath },
    async (runtime) => {
      const providerRegistry = await loadPlanProviderRegistry(
        runtime.state,
        resources,
        emit,
      );
      return createPlan({
        resources,
        state: runtime.state,
        driftDetection,
        emit,
        maxOperationAttempts,
        registry: mergeResourceRegistries(providerRegistry, registry),
        overrides,
        deploymentId: runtime.deploymentId,
        app: deployment.app,
        stage: deployment.stage,
      });
    },
  );
}
