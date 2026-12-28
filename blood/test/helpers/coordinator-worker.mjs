// The coordinator as it is deployed, with two methods that only tests call.
import coordinator, { State as Deployed } from "./runtime.mjs";

export default coordinator;

export class State extends Deployed {
  constructor(ctx, env) {
    super(ctx, env);
    // Kept in the storage, because workerd can unload an idle object.
    this.host.clock = () => Date.now() + (ctx.storage.kv.get("ahead") ?? 0);
  }

  // Each project has an object of its own, but all have the same deployment.
  fetch(request) {
    const url = new URL(request.url);
    url.pathname = url.pathname.replace(/^\/[^/]*/, "/inventory%3Adev");
    return super.fetch(new Request(url, request));
  }

  advance(milliseconds) {
    const ahead = this.ctx.storage.kv.get("ahead") ?? 0;
    this.ctx.storage.kv.put("ahead", ahead + milliseconds);
  }

  /** Adds rows from the `stores` table of another object. */
  seed(rows) {
    for (const row of rows) {
      this.ctx.storage.sql.exec(
        "INSERT INTO stores (instance_id, store_name, store_id, version, state) VALUES (?, ?, ?, ?, ?)",
        row.instance_id,
        row.store_name,
        row.store_id,
        row.version,
        row.state,
      );
    }
  }
}
