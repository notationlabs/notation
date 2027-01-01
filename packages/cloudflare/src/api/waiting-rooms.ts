import { WaitingRoom } from "@notation/blueprints-cloudflare/waiting-rooms";
import { apiToken } from "src/api/client";

/**
 * The client of Cloudflare Waiting Room. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const waitingRooms = new WaitingRoom({ token: apiToken });
