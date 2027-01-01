import { Firewall } from "@notation/blueprints-cloudflare/firewall";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare's firewall rules. It reads the API token before each call, so a call
 * without `CLOUDFLARE_API_TOKEN` fails with a message that says which token
 * deploy needs.
 */
export const firewall = new Firewall({ token: apiToken });
