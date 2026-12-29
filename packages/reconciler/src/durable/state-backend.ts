import type { StateNode } from "@notation/state";
import type { AwsTarget } from "../aws-target";
import {
  appliedStore,
  deploymentTargetStore,
  resourceStateStore,
  toStateNode,
  type ResourceSnapshot,
} from "./stores";
import type { StoreClient } from "./sdk";

/**
 * Reads deployment state from outside a workflow, for the planner and for
 * anything reporting on a deployment. A read of a resource with no record
 * creates its store with `null` state, which records nothing. Every other
 * write goes through a workflow step, which stamps the write with its step
 * key so that a replay does not repeat it.
 */
export class DurableStateBackend {
  /** The deployment this backend belongs to; workflows and the deployment
   * hold key off this rather than carrying the ID separately. */
  readonly deploymentId: string;
  readonly #client: StoreClient;
  readonly #prefix: string;

  constructor(
    client: StoreClient,
    deploymentId: string,
    readonly checkLocalCopy?: () => Promise<void>,
  ) {
    this.deploymentId = deploymentId;
    this.#client = client;
    // Keep deployment prefixes disjoint so orphan cleanup cannot delete
    // another deployment's stores.
    this.#prefix = `${encodeURIComponent(deploymentId)}:`;
  }

  storeId(resourceId: string) {
    return `${this.#prefix}${resourceId}`;
  }

  async get(id: string): Promise<StateNode | undefined> {
    return toStateNode(await this.snapshot(id));
  }

  /** The snapshot's state is `null` when the resource has no record. */
  snapshot(id: string): Promise<ResourceSnapshot> {
    return this.#read(this.storeId(id));
  }

  async values(): Promise<StateNode[]> {
    const ids = await this.#client.listStores(resourceStateStore);
    const snapshots = await Promise.all(
      ids
        .filter((id) => id.startsWith(this.#prefix))
        .map((id) => this.#read(id)),
    );
    return snapshots.map(toStateNode).filter((node) => node !== undefined);
  }

  async awsTarget(): Promise<AwsTarget | undefined> {
    const { state } = await this.#client
      .store(deploymentTargetStore, this.deploymentId)
      .get();
    return state.aws ?? undefined;
  }

  /**
   * The rotations that `recordApplied` recorded for the execution. Undefined
   * while its apply graph has not finished.
   */
  async appliedRotations(
    executionId: string,
  ): Promise<Record<string, number> | undefined> {
    const { state } = await this.#client
      .store(appliedStore, this.deploymentId)
      .get();
    return state.executionId === executionId ? state.rotations : undefined;
  }

  /** Records that every node of the execution's apply graph has finished. */
  async recordApplied(
    executionId: string,
    rotations: Record<string, number>,
  ): Promise<void> {
    await this.#client
      .store(appliedStore, this.deploymentId)
      .update((draft) => {
        draft.executionId = executionId;
        draft.rotations = rotations;
      });
  }

  #read(storeId: string): Promise<ResourceSnapshot> {
    return this.#client.store(resourceStateStore, storeId).get();
  }
}
