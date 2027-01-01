import { Devices } from "@notation/blueprints-cloudflare/devices";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare's device settings. It reads the API token before
 * each call, so a call without `CLOUDFLARE_API_TOKEN` fails with a message that
 * says which token deploy needs.
 */
export const devices = new Devices({ token: apiToken });
