import { ResourceIdUpgrade } from "./resource-ids";
import type { DeploymentHoldLease } from "./deployment-hold";
import type { ReconcilerEventEmitter } from "../events";
import type { StateNode } from "@notation/state";
import {
  appliedStore,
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
  readonly #ids: ResourceIdUpgrade;

  constructor(client: StoreClient, deploymentId: string) {
    this.deploymentId = deploymentId;
    this.#client = client;
    // Keep deployment prefixes disjoint so orphan cleanup cannot delete
    // another deployment's stores.
    this.#prefix = `${encodeURIComponent(deploymentId)}:`;
    this.#ids = new ResourceIdUpgrade(client, this.#prefix);
  }

  /** Finishes the ID upgrade before the first write under the deployment hold. */
  upgrade(lease: DeploymentHoldLease, emit?: ReconcilerEventEmitter) {
    if (lease.deploymentId !== this.deploymentId) {
      throw new Error("The lease belongs to a different deployment.");
    }
    return this.#ids.run(lease, emit);
  }

  storeId(resourceId: string) {
    return `${this.#prefix}${resourceId}`;
  }

  async get(id: string): Promise<StateNode | undefined> {
    return toStateNode(await this.snapshot(id));
  }

  /** The snapshot's state is `null` when the resource has no record. */
  async snapshot(id: string): Promise<ResourceSnapshot> {
    const projected = await this.#ids.projection();
    const snapshot = projected?.get(id);
    if (snapshot) return snapshot;
    return this.#read(this.storeId(id));
  }

  async values(): Promise<StateNode[]> {
    const projected = await this.#ids.projection(true);
    if (projected) {
      return [...projected.values()].map((snapshot) => toStateNode(snapshot)!);
    }
    const ids = await this.#client.listStores(resourceStateStore);
    const snapshots = await Promise.all(
      ids
        .filter((id) => id.startsWith(this.#prefix))
        .map((id) => this.#read(id)),
    );
    return snapshots.map(toStateNode).filter((node) => node !== undefined);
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
