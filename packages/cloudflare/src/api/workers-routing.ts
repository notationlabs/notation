import { WorkersRouting } from "@notation/blueprints-cloudflare/workers-routing";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Workers Routing. It reads the API token before each
 * call, so a call without `CLOUDFLARE_API_TOKEN` fails with a message that
 * says which token deploy needs.
 */
export const workersRouting = new WorkersRouting({ token: apiToken });
