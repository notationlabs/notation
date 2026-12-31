import { Tunnels } from "@notation/blueprints-cloudflare/tunnels";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Tunnel. It reads the API token before each call,
 * so a call without `CLOUDFLARE_API_TOKEN` fails with a message that says
 * which token deploy needs.
 */
export const tunnels = new Tunnels({ token: apiToken });
