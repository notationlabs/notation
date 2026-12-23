import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
import { counts } from "infra/shop";

export const record = $worker({
  id: "views-record",
  compatibilityDate: "2026-10-12",
  bindings: () => ({ view_counts: counts }),
});

export default {
  async fetch(request, env) {
    const { page } = await request.json<{ page: string }>();
    const total = Number((await env.view_counts.get(page)) ?? 0) + 1;
    await env.view_counts.put(page, String(total));
    return Response.json(total);
  },
} satisfies WorkerHandler<typeof record>;
