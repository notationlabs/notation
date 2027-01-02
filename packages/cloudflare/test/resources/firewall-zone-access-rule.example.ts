export function example(prefix: string) {
  const config = {
    ZoneId: process.env.NOTATION_E2E_CLOUDFLARE_ZONE_ID!,
    // An address of a documentation range, which no visitor has. The rule
    // allows nothing, so a leftover can't open the zone to anyone.
    Configuration: {
      target: "ip" as const,
      value: `198.51.100.${(parseInt(prefix.slice(-2), 16) % 254) + 1}`,
    },
    Mode: "challenge" as const,
    // Cloudflare stores some of these characters as HTML.
    Notes: `${prefix}: don't let "price" & "stock" bots in`,
  };
  return {
    config,
    drift: { ...config, Notes: `${prefix}-drift` },
    changed: {
      ...config,
      Mode: "managed_challenge" as const,
      Notes: `${prefix}-changed`,
    },
  };
}
