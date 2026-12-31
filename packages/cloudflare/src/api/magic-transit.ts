import { MagicTransit } from "@notation/blueprints-cloudflare/magic-transit";
import { apiToken } from "src/api/client";

/**
 * The client of Magic Transit. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const magicTransit = new MagicTransit({ token: apiToken });
