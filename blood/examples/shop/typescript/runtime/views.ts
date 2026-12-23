import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
import { counts } from "infra/shop";

export const views = $worker({
  id: "views",
  compatibilityDate: "2026-10-12",
  bindings: () => ({ counts }),
});

export default {
  async fetch(request, env) {
    const { page } = await request.json<{ page: string }>();
    const views = Number((await env.counts.get(page)) ?? 0) + 1;
    await env.counts.put(page, String(views));
    return Response.json(views);
  },
} satisfies WorkerHandler<typeof views>;
