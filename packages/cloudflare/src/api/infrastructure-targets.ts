import { InfrastructureTargets } from "@notation/blueprints-cloudflare/infrastructure-targets";
import { apiToken } from "src/api/client";

/**
 * The client of the targets of Access for Infrastructure. It reads the API
 * token before each call, so a call without `CLOUDFLARE_API_TOKEN` fails with
 * a message that says which token deploy needs.
 */
export const infrastructureTargets = new InfrastructureTargets({
  token: apiToken,
});
