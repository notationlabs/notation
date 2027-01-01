import { DigitalExperience } from "@notation/blueprints-cloudflare/digital-experience";
import { apiToken } from "src/api/client";

/**
 * The client of Digital Experience Monitoring. It reads the API token before
 * each call, so a call without `CLOUDFLARE_API_TOKEN` fails with a message
 * that says which token deploy needs.
 */
export const digitalExperience = new DigitalExperience({ token: apiToken });
