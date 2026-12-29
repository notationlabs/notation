import {
  createLoggerReconcilerSubscriber,
  createPlan,
  type Plan,
  type ReconcilerEventEmitter,
  type Overrides,
  type ResourceRegistry,
} from "@notation/reconciler";
import type { Deployment } from "src/config/deployment";
import { getResourceGraph } from "src/orchestrator/graph";
import {
  loadPlanProviderRegistry,
  mergeResourceRegistries,
  projectAwsSession,
} from "../resource-registry";
import { withRuntime, type NodeDurableRuntime } from "../durable-runtime";

export type { Plan, PlanNode, PlanDecision } from "@notation/reconciler";

export type PlanAppOptions = {
  deployment: Deployment;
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

export async function planApp({
  deployment,
  // Defaulted in one place: the reconciler's drift gate treats absent as on.
  driftDetection,
  maxOperationAttempts,
  registry,
  runtime: suppliedRuntime,
  databasePath,
  emit = createLoggerReconcilerSubscriber(),
  overrides,
  confirmTarget,
}: PlanAppOptions): Promise<Plan> {
  if (deployment.state === false) {
    throw new Error("Plan is unavailable with state: false.");
  }
  const nameScope = { app: deployment.app, stage: deployment.stage };
  const graph = await getResourceGraph(
    deployment.declare ?? deployment.entryPoint,
    nameScope,
  );
  return withRuntime(
    { deployment, runtime: suppliedRuntime, databasePath },
    async (runtime) => {
      await runtime.checkLocalCopy();
      const providerRegistry = await loadPlanProviderRegistry(
        runtime.state,
        graph.resources,
        emit,
      );
      return createPlan({
        resources: graph.resources,
        state: runtime.state,
        aws: projectAwsSession,
        confirmTarget,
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
