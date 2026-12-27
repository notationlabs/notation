import { Queues } from "@notation/blueprints-cloudflare/queues";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Queues. It reads the API token before each call,
 * so a call without `CLOUDFLARE_API_TOKEN` fails with a message that says
 * which token deploy needs.
 */
export const queues = new Queues({ token: apiToken });
