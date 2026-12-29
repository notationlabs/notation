import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
import { sources } from "@notation/std/resources";
import { carts } from "../infra/stores.ts";

export const api = $worker({
  id: "api",
  compatibilityDate: "2026-10-12",
  bindings: () => ({
    CARTS: carts,
    BILLING_KEY: new sources.Env("billing-key", {
      config: { key: "BILLING_KEY", version: "1" },
    }).credentials.value,
  }),
});

export default {
  async fetch(request, env) {
    return new Response(await env.CARTS.get(new URL(request.url).pathname));
  },
} satisfies WorkerHandler<typeof api>;
