import { DNS } from "@notation/blueprints-cloudflare/dns";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare DNS. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const dns = new DNS({ token: apiToken });
