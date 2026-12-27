import { D1 } from "@notation/blueprints-cloudflare/d1";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare D1. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const d1 = new D1({ token: apiToken });
