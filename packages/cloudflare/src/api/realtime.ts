import { Realtime } from "@notation/blueprints-cloudflare/realtime";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Realtime. It reads the API token before each call,
 * so a call without `CLOUDFLARE_API_TOKEN` fails with a message that says
 * which token deploy needs.
 */
export const realtime = new Realtime({ token: apiToken });
