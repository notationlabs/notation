import { Tokens } from "@notation/blueprints-cloudflare/tokens";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare's account API tokens. It reads the API token
 * before each call, so a call without `CLOUDFLARE_API_TOKEN` fails with a
 * message that says which token deploy needs.
 */
export const tokens = new Tokens({ token: apiToken });
