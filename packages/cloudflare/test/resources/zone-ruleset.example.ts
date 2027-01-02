/**
 * Sets a header on the answers of a host name that doesn't exist, so the rules
 * affect no traffic. The zone must have no other rules in this phase.
 */
export function example(prefix: string) {
  const host = `${prefix}.${process.env.NOTATION_E2E_CLOUDFLARE_ZONE_NAME}`;
  const rule = (ref: string, value: string) => ({
    ref: `${prefix}-${ref}`,
    action: "rewrite",
    expression: `(http.host eq "${host}")`,
    action_parameters: {
      headers: { "X-Notation-Test": { operation: "set", value } },
    },
  });
  const config = {
    ZoneId: process.env.NOTATION_E2E_CLOUDFLARE_ZONE_ID!,
    RulesetName: prefix,
    Kind: "zone" as const,
    Phase: "http_response_headers_transform" as const,
    Rules: [rule("one", "a")],
  };
  const two = { ...rule("two", "c"), description: "Second", enabled: false };
  return {
    config,
    drift: { ...config, Rules: [rule("one", "drift"), two] },
    changed: {
      ...config,
      Description: "Headers of the test",
      Rules: [two, rule("one", "b")],
    },
  };
}
