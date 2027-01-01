import { Observability } from "@notation/blueprints-cloudflare/observability";
import { apiToken } from "src/api/client";

/**
 * The client of Workers Observability. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const observability = new Observability({ token: apiToken });
