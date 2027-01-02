import { MtlsCertificates } from "@notation/blueprints-cloudflare/mtls-certificates";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare's mTLS certificates. It reads the API token before each
 * call, so a call without `CLOUDFLARE_API_TOKEN` fails with a message that
 * says which token deploy needs.
 */
export const mtlsCertificates = new MtlsCertificates({ token: apiToken });
