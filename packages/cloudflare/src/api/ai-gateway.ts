import { AiGateway } from "@notation/blueprints-cloudflare/ai-gateway";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare AI Gateway. It reads the API token before each
 * call, so a call without `CLOUDFLARE_API_TOKEN` fails with a message that
 * says which token deploy needs.
 */
export const aiGateway = new AiGateway({ token: apiToken });
