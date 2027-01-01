import { SSL } from "@notation/blueprints-cloudflare/ssl";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare SSL. It reads the API token before each call,
 * so a call without `CLOUDFLARE_API_TOKEN` fails with a message that says
 * which token deploy needs.
 */
export const ssl = new SSL({ token: apiToken });
