import { SmartShield } from "@notation/blueprints-cloudflare/smart-shield";
import { apiToken } from "src/api/client";

/**
 * The client of Smart Shield. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const smartShield = new SmartShield({ token: apiToken });
