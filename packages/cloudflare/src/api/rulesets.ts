import { Rulesets } from "@notation/blueprints-cloudflare/rulesets";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare rulesets. It reads the API token before each call,
 * so a call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const rulesets = new Rulesets({ token: apiToken });
