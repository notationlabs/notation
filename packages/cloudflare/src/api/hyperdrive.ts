import { Hyperdrive } from "@notation/blueprints-cloudflare/hyperdrive";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Hyperdrive. It reads the API token before each call,
 * so a call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const hyperdrive = new Hyperdrive({ token: apiToken });
