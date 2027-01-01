import { Images } from "@notation/blueprints-cloudflare/images";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Images. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const images = new Images({ token: apiToken });
