const visible = (MetricName: string) => ({
  SampledRequestsEnabled: false,
  CloudWatchMetricsEnabled: false,
  MetricName,
});

export function example(prefix: string) {
  const fixed = { Name: prefix, Scope: "REGIONAL" as const };
  const limit = (Limit: number) => ({
    Name: "limit",
    Priority: 1,
    Statement: {
      RateBasedStatement: {
        Limit,
        EvaluationWindowSec: 300,
        AggregateKeyType: "IP" as const,
      },
    },
    Action: { Block: {} },
    VisibilityConfig: visible("limit"),
  });
  const common = {
    Name: "common",
    Priority: 2,
    Statement: {
      ManagedRuleGroupStatement: {
        VendorName: "AWS",
        Name: "AWSManagedRulesCommonRuleSet",
      },
    },
    OverrideAction: { Count: {} },
    VisibilityConfig: visible("common"),
  };
  return {
    config: {
      ...fixed,
      DefaultAction: { Allow: {} },
      Description: "one",
      Rules: [limit(1000)],
      VisibilityConfig: visible(prefix),
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      DefaultAction: { Block: {} },
      Description: "two",
      Rules: [limit(2000), common],
      VisibilityConfig: visible(prefix),
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      DefaultAction: { Allow: {} },
      Description: "outside",
      Rules: [],
      VisibilityConfig: visible(prefix),
      Tags: { Name: prefix, added: "outside" },
    },
    timeout: 300,
  };
}
