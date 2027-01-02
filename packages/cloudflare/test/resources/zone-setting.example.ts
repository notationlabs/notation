/**
 * How long a visitor who has passed a challenge can go on. The zone has no rule
 * that challenges visitors. `changed` has Cloudflare's default.
 */
export function example() {
  const config = {
    ZoneId: process.env.NOTATION_E2E_CLOUDFLARE_ZONE_ID!,
    SettingId: "challenge_ttl",
  };
  return {
    config: { ...config, Value: 2700 },
    drift: { ...config, Value: 3600 },
    changed: { ...config, Value: 1800 },
    keptOnDelete: true,
  };
}
