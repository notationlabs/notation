import { CloudforceOne } from "@notation/blueprints-cloudflare/cloudforce-one";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudforce One. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const cloudforceOne = new CloudforceOne({ token: apiToken });
