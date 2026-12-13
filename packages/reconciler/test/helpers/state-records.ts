import type { StoreClient } from "@notation/durable/runtime";
import * as durable from "../../src/durable";
import type { createRuntime } from "./deployment-runtime";

// Rewrites a record as an earlier version wrote it, with no edges. Written
// to SQLite directly, as the store client would validate it against the
// current schema.
export function removeEdges(
  runtime: ReturnType<typeof createRuntime>,
  id: string,
) {
  const where = {
    $storeName: durable.resourceStateStore.name,
    $storeId: runtime.state.storeId(id),
  };
  const row = runtime.database
    .query(
      "SELECT state FROM stores WHERE store_name = $storeName AND store_id = $storeId",
    )
    .get(where) as { state: string };
  const { dependsOn: _, ...record } = JSON.parse(row.state);
  runtime.database
    .query(
      "UPDATE stores SET state = $state WHERE store_name = $storeName AND store_id = $storeId",
    )
    .run({ ...where, $state: JSON.stringify(record) });
}

export function seedResourceState(
  storeClient: StoreClient,
  storeId: string,
  resourceId: string,
) {
  return storeClient
    .store(durable.resourceStateStore, storeId)
    .update(() => resourceStateRecord(resourceId));
}

/**
 * Deletes a resource's store and creates it again at the version it had,
 * returning the new instance ID.
 */
export async function recreateResourceState(
  storeClient: StoreClient,
  storeId: string,
  resourceId: string,
) {
  const store = storeClient.store(durable.resourceStateStore, storeId);
  const { version } = await store.get();
  await storeClient.deleteStore({
    definition: durable.resourceStateStore,
    id: storeId,
  });
  for (let written = 0; written < version; written += 1) {
    await store.update(() => ({
      ...resourceStateRecord(resourceId),
      lastOperationAt: "1999-01-01T00:00:00.000Z",
    }));
  }
  return (await store.get()).instanceId;
}

export function resourceStateRecord(id: string) {
  return {
    id,
    type: "test/durable/state",
    provider: "test",
    group: null,
    config: {},
    params: {},
    output: {},
    lastOperation: "create" as const,
    lastOperationAt: new Date().toISOString(),
  };
}
