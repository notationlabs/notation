import { Notifications } from "@notation/blueprints-cloudflare/notifications";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Notifications. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const notifications = new Notifications({ token: apiToken });
