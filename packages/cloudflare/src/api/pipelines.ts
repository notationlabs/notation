import { Pipelines } from "@notation/blueprints-cloudflare/pipelines";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Pipelines. It reads the API token before each call,
 * so a call without `CLOUDFLARE_API_TOKEN` fails with a message that says
 * which token deploy needs.
 */
export const pipelines = new Pipelines({ token: apiToken });
