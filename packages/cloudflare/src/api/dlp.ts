import { DLP } from "@notation/blueprints-cloudflare/dlp";
import { apiToken } from "src/api/client";

/**
 * The client of DLP. It reads the API token before each call, so a call
 * without `CLOUDFLARE_API_TOKEN` fails with a message that says which token
 * deploy needs.
 */
export const dlp = new DLP({ token: apiToken });
