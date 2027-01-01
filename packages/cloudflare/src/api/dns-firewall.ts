import { DnsFirewall } from "@notation/blueprints-cloudflare/dns-firewall";
import { apiToken } from "src/api/client";

/**
 * The client of DNS Firewall. It reads the API token before each call, so a
 * call without `CLOUDFLARE_API_TOKEN` fails with a message that says which
 * token deploy needs.
 */
export const dnsFirewall = new DnsFirewall({ token: apiToken });
