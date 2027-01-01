import { CustomPages } from "@notation/blueprints-cloudflare/custom-pages";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare custom pages. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const customPages = new CustomPages({ token: apiToken });
