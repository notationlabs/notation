import { Zones } from "@notation/blueprints-cloudflare/zones";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare zones. It reads the API token before each call, so
 * a call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const zones = new Zones({ token: apiToken });
