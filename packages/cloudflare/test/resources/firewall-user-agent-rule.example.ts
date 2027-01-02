export function example(prefix: string) {
  const config = {
    ZoneId: process.env.NOTATION_E2E_CLOUDFLARE_ZONE_ID!,
    // No browser sends this header, so the rule matches no visitor.
    Configuration: { target: "ua" as const, value: `${prefix}/1.0` },
    Mode: "managed_challenge" as const,
    // Cloudflare stores some of these characters as HTML.
    Description: `${prefix}: don't let "price" & "stock" bots in`,
  };
  const changed = {
    ...config,
    Configuration: { target: "ua" as const, value: `${prefix}/2.0` },
    Mode: "block" as const,
    Description: `${prefix} & others`,
    Paused: true,
  };
  return {
    config,
    changed,
    drift: { ...changed, Description: `${prefix} drifted`, Paused: false },
  };
}
