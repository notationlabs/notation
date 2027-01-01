import { LoadBalancing } from "@notation/blueprints-cloudflare/load-balancers";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Load Balancing. It reads the API token before each call, so a call
 * without `CLOUDFLARE_API_TOKEN` fails with a message that says which token
 * deploy needs.
 */
export const loadBalancers = new LoadBalancing({ token: apiToken });
