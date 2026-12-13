import type { NodeDurableRuntime } from "@notation/core";
import { resourceStateStore } from "@notation/reconciler/durable";

/**
 * Takes the record of `id` back to the one that deploy writes before a
 * create, as if the process had stopped after the create and before deploy
 * recorded it. The resource must have no provider-assigned outputs.
 */
export async function forgetCreate(runtime: NodeDurableRuntime, id: string) {
  await runtime.storeClient.updateStore({
    definition: resourceStateStore,
    id: runtime.state.storeId(id),
    // Typed as any, as the draft type of a record is too deep for tsc.
    updater: (draft: any) => {
      if (!draft) throw new Error(`${id} has no record`);
      draft.lastOperation = "creating";
      delete draft.needsRead;
    },
  });
}
