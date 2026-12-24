import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
import { counts } from "infra/shop";

export const count = $worker({
  id: "views-count",
  compatibilityDate: "2026-10-12",
  bindings: () => ({ view_counts: counts }),
});

export default {
  async fetch(request, env) {
    const page = new URL(request.url).searchParams.get("page");
    if (page === null) {
      return Response.json({ error: "page is missing" }, { status: 400 });
    }
    return Response.json(Number((await env.view_counts.get(page)) ?? 0));
  },
} satisfies WorkerHandler<typeof count>;
