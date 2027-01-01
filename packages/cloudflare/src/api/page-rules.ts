import { PageRules } from "@notation/blueprints-cloudflare/page-rules";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Page Rules. It reads the API token before each call, so a call
 * without `CLOUDFLARE_API_TOKEN` fails with a message that says which token
 * deploy needs.
 */
export const pageRules = new PageRules({ token: apiToken });
