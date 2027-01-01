import { DataLocalization } from "@notation/blueprints-cloudflare/data-localization";
import { apiToken } from "src/api/client";

/**
 * The client of the Data Localization Suite. It reads the API token before
 * each call, so a call without `CLOUDFLARE_API_TOKEN` fails with a message
 * that says which token deploy needs.
 */
export const dataLocalization = new DataLocalization({ token: apiToken });
