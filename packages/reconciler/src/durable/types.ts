import type { BaseResource, RecordedOutputs } from "@notation/resource";
import type { AwsSession } from "../aws-target";
import type { ReconcilerEventEmitter } from "../events";
import type { Overrides } from "../overrides";
import type { PrefetchedValues } from "../prefetch";
import type { decideSource } from "../sources";
import type { ResourceRegistry } from "../resource-registry";
import type { DeploymentHoldLease } from "./deployment-hold";
import type { DurableStateBackend } from "./state-backend";

export type DurableWorkflowOptions = {
  executionId: string;
  resources: BaseResource[];
  state: DurableStateBackend;
  /**
   * The lease of this execution on the deployment hold, which the process
   * that runs the execution keeps. See `keepDeploymentHold`.
   */
  lease: DeploymentHoldLease;
  registry?: ResourceRegistry;
  dryRun?: boolean;
  emit?: ReconcilerEventEmitter;
  maxOperationAttempts?: number;
  /**
   * How many nodes of a graph may have a provider call or a state write in
   * flight at once. Defaults to `DEFAULT_CONCURRENCY`.
   */
  concurrency?: number;
  /** Required for a stage with AWS resources. */
  aws?: () => Promise<AwsSession>;
  /** What the user passed as `--confirm-target`. */
  confirmTarget?: string;
};

export type DurableDeployOptions = DurableWorkflowOptions & {
  driftDetection?: boolean;
  /** The app that starts each generated physical name. */
  app: string;
  /** The stage that follows the app in each generated physical name. */
  stage: string;
  /**
   * The replaces and credentials that the user asked for. Each delivery of
   * the execution must pass the same overrides, or the replay decides
   * differently.
   */
  overrides?: Overrides;
};

export type CheckedSource = {
  params: Record<string, unknown>;
  change: ReturnType<typeof decideSource>;
};

/** The options of deploy, with what deploy reads at its start. */
export type DeployContext = DurableDeployOptions & {
  /** Reuse a checked revision if the source still has the same inputs. */
  sources?: ReadonlyMap<string, CheckedSource>;
  /** The outputs that `~state` refs read, from state at the start. */
  recordedOutputs: RecordedOutputs;
  /**
   * What each class's `prefetch` returned in this delivery of deploy. The
   * first call in a delivery calls `prefetch`, and later calls return the
   * same promise. Call it only where a `read` or `loadCredential` of a
   * source that `canPrefetch` accepts runs.
   */
  getPrefetched: () => Promise<PrefetchedValues>;
  /**
   * Set when an earlier delivery finished the apply graph: how often it
   * rotated at each `obtain` scope. Its nodes then only replay, and no
   * operation needs the value of a credential.
   */
  applied?: Record<string, number>;
  /** How often this delivery rotated or replayed a rotation at each scope. */
  rotations: Map<string, number>;
};
