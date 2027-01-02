import { ResourceIdUpgrade } from "./resource-ids";
import type { DeploymentHoldLease } from "./deployment-hold";
import type { ReconcilerEventEmitter } from "../events";
import type { StateNode } from "@notation/state";
import type { AwsTarget } from "../aws-target";
import type { HideRecord } from "../sensitive";
import {
  appliedStore,
  deploymentTargetStore,
  legacyResourceStore,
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
  readonly #ids: ResourceIdUpgrade | undefined;

  constructor(
    client: StoreClient,
    deploymentId: string,
    readonly checkLocalCopy?: () => Promise<void>,
    /** The store that a workflow writes the records to. */
    readonly recordStore = resourceStateStore,
    /** See `hiding`. */
    private readonly hide: HideRecord = (record) => record,
  ) {
    this.deploymentId = deploymentId;
    this.#client = client;
    // Keep deployment prefixes disjoint so orphan cleanup cannot delete
    // another deployment's stores.
    this.#prefix = `${encodeURIComponent(deploymentId)}:`;
    if (recordStore !== legacyResourceStore) {
      this.#ids = new ResourceIdUpgrade(client, this.#prefix, hide);
    }
  }

  /** The ID in state by the new ID, or undefined once an upgrade has begun. */
  async oldIds() {
    return this.#ids?.oldIds();
  }

  /** The same records under their old IDs, for a run that v0.40 started. */
  withOldIds() {
    return new DurableStateBackend(
      this.#client,
      this.deploymentId,
      this.checkLocalCopy,
      legacyResourceStore,
      this.hide,
    );
  }

  /**
   * The same records, with a marker in place of each sensitive value that a
   * record from before state had markers still holds. See `recordHider`.
   */
  hiding(hide: HideRecord) {
    return new DurableStateBackend(
      this.#client,
      this.deploymentId,
      this.checkLocalCopy,
      this.recordStore,
      hide,
    );
  }

  /** Finishes the ID upgrade before the first write under the deployment hold. */
  upgrade(lease: DeploymentHoldLease, emit?: ReconcilerEventEmitter) {
    if (lease.deploymentId !== this.deploymentId) {
      throw new Error("The lease belongs to a different deployment.");
    }
    if (!this.#ids) throw new Error("This run keeps the old IDs.");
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
    const projected = await this.#ids?.projection();
    const snapshot = projected?.get(id);
    if (snapshot) return this.#hidden(snapshot);
    return this.#read(this.storeId(id));
  }

  async values(): Promise<StateNode[]> {
    return (await this.#snapshots())
      .map(toStateNode)
      .filter((node) => node !== undefined);
  }

  /** Read the store identities in the same snapshot as the copies under review. */
  async reviewSnapshot() {
    const records: StateNode[] = [];
    const instances = new Map<string, string>();
    for (const snapshot of await this.#snapshots()) {
      const node = toStateNode(snapshot);
      if (!node) continue;
      records.push(node);
      instances.set(node.id, snapshot.instanceId);
    }
    return { records, instances };
  }

  async #snapshots(): Promise<ResourceSnapshot[]> {
    const projected = await this.#ids?.projection(true);
    if (projected) {
      return [...projected.values()].map((found) => this.#hidden(found));
    }
    const ids = await this.#client.listStores(this.recordStore);
    return Promise.all(
      ids
        .filter((id) => id.startsWith(this.#prefix))
        .map((id) => this.#read(id)),
    );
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

  async #read(storeId: string): Promise<ResourceSnapshot> {
    return this.#hidden(
      await this.#client.store(this.recordStore, storeId).get(),
    );
  }

  #hidden(snapshot: ResourceSnapshot): ResourceSnapshot {
    const state = snapshot.state && this.hide(snapshot.state);
    return state === snapshot.state
      ? snapshot
      : { ...snapshot, state, unhidden: true };
  }
}
