import { RuntimeObject } from "@notation/durable/cloudflare";
import { durableValueCodec } from "@notation/durable/runtime";

// The stores that packages/reconciler/src/durable/stores.ts defines.
const RECORDS = "notation/resource-state";
const LOCK = "notation/deployment-hold";
const ROTATIONS = "notation/deployment-applied";
const TARGET = "notation/deployment-target";

/** Whether a store has the state that a read creates it with. */
const INITIAL = {
  [RECORDS]: (state) => state === null,
  [LOCK]: (state) => state.holder === null,
  [ROTATIONS]: (state) => state.executionId === null,
  [TARGET]: (state) => state.aws === null,
};

const WRITES = [
  "insertStore",
  "commitStoreMutation",
  "commitStoreDeletion",
  "deleteStore",
];

const LEASE = 60_000;

class Refusal extends Error {}

/**
 * The state of one deployment. It refuses a change to the state by an
 * execution that doesn't have the lock.
 *
 * The TypeScript engine writes through Durable's WebSocket, and the Blood
 * engine with the operations of `fetch`.
 */
export class State extends RuntimeObject() {
  constructor(ctx, env) {
    super(ctx, env);
    // Durable calls this in the transaction of each write, after the write.
    // An error undoes the write.
    this.host.hooks.beforeReplyWrite = (call) => this.#check(call);
  }

  /**
   * Runs one operation of the Blood engine, which sends it again until it gets
   * an answer. A repeated operation gives the same result.
   */
  async fetch(request) {
    if (request.method !== "POST") return super.fetch(request);
    const { pathname } = new URL(request.url);
    const deployment = decodeURIComponent(pathname.slice(1));
    const { op, ...params } = await request.json();
    try {
      return Response.json(
        this.ctx.storage.transactionSync(() =>
          this.#run(op, deployment, params),
        ),
      );
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      return Response.json({ refused: error.message }, { status: 409 });
    }
  }

  #run(op, deployment, params) {
    if (op === "records") return this.#contents(deployment);
    if (op === "lock") return this.#lock(deployment, params.run);
    if (!["write", "remove", "target", "renew", "unlock"].includes(op)) {
      throw new Refusal("unknown");
    }
    if (!this.#hasLock(params.lock)) throw new Refusal("lost");
    if (op === "write") this.#write(deployment, params);
    if (op === "remove") this.#write(deployment, { ...params, state: "null" });
    if (op === "target") this.#put(TARGET, deployment, params.state);
    this.#setHolder(deployment, op === "unlock" ? null : params.lock);
    return {};
  }

  /** A CLI asks for an upgrade when a store that it needs is left out. */
  #contents(deployment) {
    const [target] = this.ctx.storage.sql
      .exec("SELECT state FROM stores WHERE store_name = ?", TARGET)
      .toArray();
    return {
      records: this.#records(deployment),
      target: target?.state ?? "null",
    };
  }

  #records(deployment) {
    const prefix = `${encodeURIComponent(deployment)}:`;
    return this.ctx.storage.sql
      .exec(
        "SELECT store_id, version, state FROM stores WHERE store_name = ? ORDER BY store_id",
        RECORDS,
      )
      .toArray()
      .filter((row) => row.store_id.startsWith(prefix))
      .map(({ store_id, version, state }) => ({
        id: store_id.slice(prefix.length),
        version,
        state,
      }));
  }

  /**
   * Each lock gets a new ID, so that a write from before another lock is
   * refused. Only a repeated request finds its own `run` in the holder.
   */
  #lock(deployment, run) {
    const holder = this.#holder();
    const mine = `blood:${run}:`;
    const repeated = holder?.executionId.startsWith(mine);
    if (holder && !repeated && holder.expiresAt > this.host.clock()) {
      throw new Refusal("busy");
    }
    const lock = repeated ? holder.executionId : mine + crypto.randomUUID();
    this.#setHolder(deployment, lock);
    return { lock, ...this.#contents(deployment) };
  }

  #write(deployment, { id, expected, state }) {
    const row = [RECORDS, `${encodeURIComponent(deployment)}:${id}`];
    const [found] = this.ctx.storage.sql
      .exec(
        "SELECT version, state FROM stores WHERE store_name = ? AND store_id = ?",
        ...row,
      )
      .toArray();
    const version = found?.version ?? 0;
    if (version === expected + 1 && found.state === state) return;
    if (version !== expected) throw new Refusal("changed");
    this.#put(...row, state);
  }

  #setHolder(deployment, executionId) {
    const holder = executionId && {
      executionId,
      expiresAt: this.host.clock() + LEASE,
    };
    this.#put(LOCK, deployment, JSON.stringify({ holder }));
  }

  #put(name, id, state) {
    this.ctx.storage.sql.exec(
      `INSERT INTO stores (instance_id, store_name, store_id, version, state)
       VALUES (?, ?, ?, 1, ?)
       ON CONFLICT (store_name, store_id)
       DO UPDATE SET version = version + 1, state = excluded.state`,
      crypto.randomUUID(),
      name,
      id,
      state,
    );
  }

  #check({ client, method, args }) {
    if (client !== "stores" || !WRITES.includes(method)) return;
    const [change] = durableValueCodec.decode(args).value;
    const { name } = change.definition;
    if (!(name in INITIAL)) return;
    if (method === "insertStore") {
      // A read adds the row that it doesn't find.
      if (INITIAL[name](change.snapshot.state)) return;
    } else if (method === "commitStoreMutation" && name === LOCK) {
      this.#checkLock(change);
      return;
    } else if (method === "commitStoreMutation" && name === ROTATIONS) {
      // This write has no step.
      if (this.#hasLock(change.nextState.executionId)) return;
    } else if (method === "commitStoreMutation" && name === TARGET) {
      if (this.#hasLock(change.stepId?.executionId)) return;
    } else if (method !== "deleteStore" && name === RECORDS) {
      // A v0.40.0 Blood deploy can have taken the lock before the upgrade.
      // Its writes carry no execution ID, even when it still owns the lock.
      if (!change.stepId) {
        throw new Error(
          "This CLI cannot save changes to the upgraded state store. The cloud may already have changed. Update Notation, check the resources and run the command again.",
        );
      }
      if (this.#hasLock(change.stepId.executionId)) return;
    }
    throw new Error("Another deploy took the lock, so this change is refused");
  }

  #checkLock({ id, expected, nextState, stepId }) {
    const before = expected.state.holder;
    const after = nextState.holder;
    if (!after) return;
    // Older workflows finish with a no-op update when a new run has
    // taken over. That step must leave the new lease's expiry alone.
    if (
      stepId &&
      stepId.executionId !== after.executionId &&
      after.executionId === before?.executionId &&
      after.expiresAt === before.expiresAt
    ) {
      return;
    }
    if (after.executionId !== before?.executionId) {
      if (after.executionId !== stepId?.executionId) {
        throw new Error(
          "This version of Notation can't deploy to this state store. Update Notation.",
        );
      }
      if (before?.expiresAt > this.host.clock()) {
        throw new Error("Another deploy still has the lock");
      }
    }
    // The clock of the client can be wrong.
    this.ctx.storage.sql.exec(
      `UPDATE stores SET state = json_set(state, '$.holder.expiresAt', ?)
       WHERE store_name = ? AND store_id = ?
         AND json_extract(state, '$.holder.executionId') = ?`,
      this.host.clock() + LEASE,
      LOCK,
      id,
      after.executionId,
    );
  }

  #hasLock(executionId) {
    return Boolean(executionId) && this.#holder()?.executionId === executionId;
  }

  #holder() {
    const [row] = this.ctx.storage.sql
      .exec("SELECT state FROM stores WHERE store_name = ?", LOCK)
      .toArray();
    const holder = row && JSON.parse(row.state).holder;
    // Before leases, the holder was text, which counts as nobody.
    return typeof holder === "object" ? holder : null;
  }
}
