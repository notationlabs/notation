import { EmailRouting } from "@notation/blueprints-cloudflare/email-routing";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Email Routing. It reads the API token before each call,
 * so a call without `CLOUDFLARE_API_TOKEN` fails with a message that says
 * which token deploy needs.
 */
export const emailRouting = new EmailRouting({ token: apiToken });
