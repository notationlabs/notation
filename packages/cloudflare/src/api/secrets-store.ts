import { SecretsStore } from "@notation/blueprints-cloudflare/secrets-store";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Secrets Store. It reads the API token before each
 * call, so a call without `CLOUDFLARE_API_TOKEN` fails with a message that
 * says which token deploy needs.
 */
export const secretsStore = new SecretsStore({ token: apiToken });
