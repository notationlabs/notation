import { WorkersForPlatforms } from "@notation/blueprints-cloudflare/workers-for-platforms";
import { apiToken } from "src/api/client";

/**
 * The client of Workers for Platforms. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const workersForPlatforms = new WorkersForPlatforms({ token: apiToken });
