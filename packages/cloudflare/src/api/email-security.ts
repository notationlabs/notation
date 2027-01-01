import { EmailSecurity } from "@notation/blueprints-cloudflare/email-security";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Email Security. It reads the API token before each call,
 * so a call without `CLOUDFLARE_API_TOKEN` fails with a message that says
 * which token deploy needs.
 */
export const emailSecurity = new EmailSecurity({ token: apiToken });
