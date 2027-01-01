import { Addressing } from "@notation/blueprints-cloudflare/addressing";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare's IP addressing. It reads the API token before each
 * call, so a call without `CLOUDFLARE_API_TOKEN` fails with a message that
 * says which token deploy needs.
 */
export const addressing = new Addressing({ token: apiToken });
