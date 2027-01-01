import { MoQ } from "@notation/blueprints-cloudflare/moq";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Media over QUIC. It reads the API token before each call,
 * so a call without `CLOUDFLARE_API_TOKEN` fails with a message that says
 * which token deploy needs.
 */
export const moq = new MoQ({ token: apiToken });
