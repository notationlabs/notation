import { WafDetections } from "@notation/blueprints-cloudflare/waf-detections";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare's WAF detections. It reads the API token before each call, so a call
 * without `CLOUDFLARE_API_TOKEN` fails with a message that says which token
 * deploy needs.
 */
export const wafDetections = new WafDetections({ token: apiToken });
