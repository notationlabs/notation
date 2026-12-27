import { Artifacts } from "@notation/blueprints-cloudflare/artifacts";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Artifacts. It reads the API token before each
 * call, so a call without `CLOUDFLARE_API_TOKEN` fails with a message that
 * says which token deploy needs.
 */
export const artifacts = new Artifacts({ token: apiToken });
