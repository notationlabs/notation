import { WebAnalytics } from "@notation/blueprints-cloudflare/web-analytics";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Web Analytics. It reads the API token before each
 * call, so a call without `CLOUDFLARE_API_TOKEN` fails with a message that says
 * which token deploy needs.
 */
export const webAnalytics = new WebAnalytics({ token: apiToken });
