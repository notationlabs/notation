import { Vectorize } from "@notation/blueprints-cloudflare/vectorize";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Vectorize. It reads the API token before each
 * call, so a call without `CLOUDFLARE_API_TOKEN` fails with a message that
 * says which token deploy needs.
 */
export const vectorize = new Vectorize({ token: apiToken });
