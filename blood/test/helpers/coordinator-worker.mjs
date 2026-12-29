// The coordinator as it is deployed, with two methods that only tests call.
import coordinator, { State as Deployed } from "./runtime.mjs";

export default coordinator;

export class State extends Deployed {
  constructor(ctx, env) {
    super(ctx, env);
    // Kept in the storage, because workerd can unload an idle object.
    this.host.clock = () => Date.now() + (ctx.storage.kv.get("ahead") ?? 0);
  }

  // The proxy routes by object name. The stores use the app and stage.
  fetch(request) {
    const url = new URL(request.url);
    url.pathname = url.pathname.replace(
      /^\/[^/]*/,
      `/${encodeURIComponent(this.ctx.storage.kv.get("deployment"))}`,
    );
    return super.fetch(new Request(url, request));
  }

  advance(milliseconds) {
    const ahead = this.ctx.storage.kv.get("ahead") ?? 0;
    this.ctx.storage.kv.put("ahead", ahead + milliseconds);
  }

  /** Adds rows from the `stores` table of another object. */
  seed(rows, deployment) {
    if (deployment) this.ctx.storage.kv.put("deployment", deployment);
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
