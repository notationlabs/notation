import { PageShield } from "@notation/blueprints-cloudflare/page-shield";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Page Shield. It reads the API token before each call, so a call
 * without `CLOUDFLARE_API_TOKEN` fails with a message that says which token
 * deploy needs.
 */
export const pageShield = new PageShield({ token: apiToken });
