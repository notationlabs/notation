import { Web3 } from "@notation/blueprints-cloudflare/web3";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Web3. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const web3 = new Web3({ token: apiToken });
