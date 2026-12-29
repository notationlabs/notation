import { randomUUID } from "node:crypto";
import {
  deploymentHolder,
  deploymentHoldStore,
  keepDeploymentHold,
  resourceStateStore,
  type DeploymentHoldLease,
} from "@notation/reconciler/durable";
import type { StateNode } from "@notation/state";
import * as v from "valibot";
import type { NodeDurableRuntime } from "../provisioner/durable-runtime";
import { serveRequests, type Channel } from "./line-protocol";

type StateRequest =
  | { op: "records" | "upgrade" | "lock" | "renew" | "unlock" }
  | { op: "write"; record: unknown }
  | { op: "remove"; id: string };

/** The Blood engine makes the decisions. This process owns the WebSocket
 * and the lease, which it renews even while Blood waits on the provider. */
export async function serveState(
  runtime: NodeDurableRuntime,
  channel: Channel,
) {
  const { deploymentId, storeClient, state, clock } = runtime;
  const hold = storeClient.store(deploymentHoldStore, deploymentId);
  let lease: DeploymentHoldLease | undefined;
  // While we own the lease, only our writes change the deployment. Fetch
  // every record once, then check its version again before each write.
  let records: Map<string, StateNode> | undefined;

  async function lock() {
    if (lease) {
      throw new Error(`Already deploying ${deploymentId}`);
    }
    const executionId = randomUUID();
    await runtime.checkRemoteStore(executionId, "notation state deploy --live");
    const next = keepDeploymentHold({
      executionId,
      storeClient,
      deploymentId,
      clock,
    });
    try {
      const snapshot = await hold.get();
      const holder = deploymentHolder(snapshot.state);
      if (holder && typeof holder !== "string" && holder.expiresAt > clock()) {
        throw busy();
      }
      const result = await hold.updateFrom(snapshot, () => ({
        version: 2,
        lease: {
          executionId: next.executionId,
          expiresAt: clock() + next.duration,
        },
      }));
      if (!result.updated) {
        throw busy();
      }
      await next.assertHeld();
      records = undefined;
      lease = next;
    } finally {
      if (!lease) {
        await next.release();
      }
    }
  }

  function busy() {
    return new Error(`Another deploy of ${deploymentId} is running`);
  }

  async function answer(request: StateRequest) {
    if (request.op === "records") {
      await lease?.assertHeld();
      if (records) return { records: [...records.values()] };
      const snapshot = await state.reviewSnapshot();
      return {
        records: snapshot.records.map((record) => ({
          ...record,
          instanceId: snapshot.instances.get(record.id),
        })),
      };
    }
    if (request.op === "lock") {
      await lock();
      return {};
    }
    if (!lease) {
      throw new Error(`No lock on ${deploymentId}`);
    }
    if (request.op === "unlock") {
      await lease.release();
      lease = undefined;
      records = undefined;
      return {};
    }
    await lease.assertHeld();
    if (request.op === "renew") {
      return {};
    }
    if (request.op === "upgrade") {
      let count = 0;
      await state.upgrade(lease, (event) => {
        if (event.event === "reconciler.state.renaming") count = event.count;
      });
      records = new Map((await state.values()).map((node) => [node.id, node]));
      return { count };
    }
    if (!records)
      throw new Error("Check the resource ID format before writing");
    if (request.op !== "write" && request.op !== "remove") {
      throw new Error("Unknown state operation");
    }
    const record =
      request.op === "write"
        ? v.parse(resourceStateStore.schema, request.record)
        : null;
    const id = request.op === "remove" ? request.id : record?.id;
    if (!id) {
      throw new Error("Missing resource ID");
    }
    const store = storeClient.store(resourceStateStore, state.storeId(id));
    const snapshot = await store.get();
    const previous = records.get(id);
    if (
      previous ? snapshot.version !== previous.version : snapshot.state !== null
    ) {
      throw new Error(`The state of ${id} changed during deploy`);
    }
    await lease.assertHeld();
    if (record) {
      const result = await store.updateFrom(snapshot, () => record);
      if (!result.updated) {
        throw new Error(`The state of ${id} changed during deploy`);
      }
      records.set(id, { ...record, version: result.version });
    } else {
      const result = await store.deleteFrom(snapshot);
      if (!result.deleted) {
        throw new Error(`The state of ${id} changed during deploy`);
      }
      records.delete(id);
    }
    return {};
  }

  try {
    channel.write(`${JSON.stringify({ deploymentId })}\n`);
    await serveRequests<StateRequest>(channel, answer);
  } finally {
    await lease?.release();
  }
}
