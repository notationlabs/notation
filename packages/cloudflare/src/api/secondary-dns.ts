import { SecondaryDns } from "@notation/blueprints-cloudflare/secondary-dns";
import { apiToken } from "src/api/client";

/**
 * The client of Secondary DNS. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const secondaryDns = new SecondaryDns({ token: apiToken });
