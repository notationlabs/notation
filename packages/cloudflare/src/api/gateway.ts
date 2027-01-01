import { Gateway } from "@notation/blueprints-cloudflare/gateway";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Gateway. It reads the API token before each call, so
 * a call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const gateway = new Gateway({ token: apiToken });
