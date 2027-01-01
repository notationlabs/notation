import { Pages } from "@notation/blueprints-cloudflare/pages";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Pages. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const pages = new Pages({ token: apiToken });
