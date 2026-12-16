import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
import { greetings } from "../infra/main";

declare const Response: typeof import("@cloudflare/workers-types").Response;

export const api = $worker({
  id: "api",
  compatibilityDate: "2026-10-12",
  bindings: () => ({ GREETINGS: greetings }),
});

export default {
  async fetch(_request, env) {
    const message = await env.GREETINGS.get("welcome");
    return new Response(`${message}, world!`);
  },
} satisfies WorkerHandler<typeof api>;
