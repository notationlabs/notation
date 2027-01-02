import { isDeepStrictEqual } from "node:util";
import { mapCredentialMarkers, resourceIdFor } from "@notation/resource";
import * as v from "valibot";
import { qualifySourceVersion } from "../credentials";
import { eventContext, type ReconcilerEventEmitter } from "../events";
import type { HideRecord } from "../sensitive";
import type { DeploymentHoldLease } from "./deployment-hold";
import type { StoreClient } from "./sdk";
import {
  idFormatStore,
  legacyResourceStore,
  resourceStateStore,
  type ResourceRecord,
  type ResourceSnapshot,
} from "./stores";

function rename(records: Map<string, ResourceSnapshot>) {
  const ids = new Map<string, string>();
  const sources = new Set<string>();
  for (const { state } of records.values()) {
    if (state?.kind === "credential-source") sources.add(state.id);
    if (state) ids.set(state.id, resourceIdFor(state, state.id));
  }
  const renamed = new Map<string, ResourceSnapshot>();
  const resolve = (id: string) => ids.get(id) ?? id;
  for (const snapshot of records.values()) {
    const record = snapshot.state;
    if (!record) continue;
    const id = resolve(record.id);
    if (renamed.has(id)) {
      throw new Error(
        `Multiple records would have the ID ${id}. Stopped before renaming them.`,
      );
    }
    // Markers also occur in outputs and retired instances. Plain strings
    // such as cloud names and user data must stay byte for byte the same.
    const state = mapCredentialMarkers(record, (marker) => {
      const { $credential } = marker;
      const resource = resolve($credential.resource);
      const version =
        sources.has($credential.resource) && $credential.version !== null
          ? qualifySourceVersion(resource, $credential.version)
          : $credential.version;
      return { ...marker, $credential: { ...$credential, resource, version } };
    }) as ResourceRecord;
    state.id = id;
    if (state.dependsOn) state.dependsOn = state.dependsOn.map(resolve);
    if (state.pendingUpdate) {
      state.pendingUpdate.dependsOn =
        state.pendingUpdate.dependsOn.map(resolve);
    }
    for (const retired of state.retired ?? []) {
      retired.dependsOn = retired.dependsOn.map(resolve);
    }
    renamed.set(id, { ...snapshot, state });
  }
  return renamed;
}

// During copying every reader uses the complete old set, projected to new
// IDs. A single conditional write switches readers to the complete new set.
// Separate store names let an old ID equal another record's destination.
export class ResourceIdUpgrade {
  readonly #markerId: string;
  #ready = false;

  constructor(
    private readonly client: StoreClient,
    private readonly prefix: string,
    private readonly hide: HideRecord,
  ) {
    this.#markerId = prefix + ":notation:resource-ids";
  }

  get #format() {
    return this.client.store(idFormatStore, this.#markerId);
  }

  async #status() {
    const snapshot = await this.#format.get();
    // Durable validates writes only. Never guess the meaning of a future version.
    if (!v.is(idFormatStore.schema, snapshot.state)) {
      throw new Error(
        "Unsupported resource ID format. Upgrade the CLI before continuing.",
      );
    }
    this.#ready = snapshot.state?.phase === "ready";
    return snapshot;
  }

  async #legacy() {
    const keys = (await this.client.listStores(legacyResourceStore)).filter(
      (key) => key.startsWith(this.prefix) && key !== this.#markerId,
    );
    const rows = await Promise.all(
      keys.map(async (key) => {
        const snapshot = await this.client
          .store(legacyResourceStore, key)
          .get();
        if (!v.is(legacyResourceStore.schema, snapshot.state)) {
          throw new Error(
            `Cannot upgrade the resource record at ${key}. Its format is unsupported.`,
          );
        }
        if (snapshot.state && key !== this.prefix + snapshot.state.id) {
          throw new Error(`The resource ID in state does not match ${key}.`);
        }
        return [key, snapshot] as const;
      }),
    );
    return new Map(rows);
  }

  /** Returns the records for plan and validation until the copies are complete. */
  async projection(refresh = false) {
    if (this.#ready && !refresh) return;
    const status = await this.#status();
    if (status.state && status.state.phase !== "copying") return;
    const records = await this.#legacy();
    // Cleanup may have started while a plan read the old records.
    const after = await this.#status();
    if (after.state && after.state.phase !== "copying") return;
    if (records.size) return rename(records);
  }

  /** The ID in state by the new ID, or undefined once an upgrade has begun. */
  async oldIds(): Promise<Map<string, string> | undefined> {
    const status = await this.#status();
    if (status.state) return;
    const ids = new Map<string, string>();
    for (const { state } of (await this.#legacy()).values()) {
      if (state) ids.set(resourceIdFor(state, state.id), state.id);
    }
    return ids;
  }

  async run(lease: DeploymentHoldLease, emit?: ReconcilerEventEmitter) {
    let status = await this.#status();
    if (status.state?.phase === "ready") return;
    // v0.40 can have taken the hold before this version went on.
    await lease.shutOutOldVersions();
    // A shared store refuses a write that doesn't name the holder's execution.
    const stepId = (part: string) => ({
      executionId: lease.executionId,
      stepKey: `notation:resource-ids:${part}`,
    });
    const advance = async (phase: "copying" | "cleaning" | "ready") => {
      await lease.assertHeld();
      const result = await this.client.updateStoreFrom({
        definition: idFormatStore,
        id: this.#markerId,
        snapshot: status,
        updater: () => ({
          id: "Notation state v2 (upgrade the CLI)" as const,
          format: 2 as const,
          phase,
        }),
        stepId: stepId(phase),
      });
      if (!result.updated) {
        throw new Error("The resource ID format changed during upgrade.");
      }
      status = { ...status, state: result.state, version: result.version };
    };

    const records = await this.#legacy();
    if (status.state?.phase !== "cleaning") {
      const copies = rename(records);
      if (!status.state && records.size) await advance("copying");
      if (copies.size) {
        await emit?.({
          level: "info",
          event: "reconciler.state.renaming",
          ...eventContext(),
          count: copies.size,
        });
      }
      for (const [id, copy] of copies) {
        const state = this.hide(copy.state!);
        const target = this.client.store(resourceStateStore, this.prefix + id);
        const snapshot = await target.get();
        if (snapshot.state !== null) {
          // A previous attempt may have stopped just after writing this copy.
          if (isDeepStrictEqual(this.hide(snapshot.state), state)) continue;
          throw new Error(
            `The destination record for ${id} differs from the original.`,
          );
        }
        await lease.assertHeld();
        const result = await this.client.updateStoreFrom({
          definition: resourceStateStore,
          id: this.prefix + id,
          snapshot,
          updater: () => state,
          stepId: stepId(`copy:${id}`),
        });
        if (!result.updated) {
          throw new Error(`The record for ${id} changed during upgrade.`);
        }
      }
      if (records.size) await advance("cleaning");
    }
    for (const [key, snapshot] of records) {
      await lease.assertHeld();
      const result = await this.client.deleteStoreFrom({
        definition: legacyResourceStore,
        id: key,
        snapshot,
        stepId: stepId(`remove:${key}`),
      });
      if (!result.deleted) {
        throw new Error(`The record for ${key} changed during upgrade.`);
      }
    }
    await advance("ready");
    this.#ready = true;
  }
}
