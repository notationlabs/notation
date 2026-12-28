import { RuntimeObject } from "@notation/durable/cloudflare";

// The stores that packages/reconciler/src/durable/stores.ts defines.
const RECORDS = "notation/resource-state";
const LOCK = "notation/deployment-hold";

const LEASE = 60_000;

class Refusal extends Error {}

/**
 * The state of one deployment. The TypeScript engine writes through Durable's WebSocket, and the Blood
 * engine with the operations of `fetch`.
 */
export class State extends RuntimeObject() {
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
    if (op === "records") return { records: this.#records(deployment) };
    if (op === "lock") return this.#lock(deployment, params.run);
    if (!["write", "remove", "renew", "unlock"].includes(op)) {
      throw new Refusal("unknown");
    }
    if (!this.#hasLock(params.lock)) throw new Refusal("lost");
    if (op === "write") this.#write(deployment, params);
    if (op === "remove") this.#write(deployment, { ...params, state: "null" });
    this.#setHolder(deployment, op === "unlock" ? null : params.lock);
    return {};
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
    return { lock, records: this.#records(deployment) };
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
