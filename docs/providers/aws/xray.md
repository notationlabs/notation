# AWS X-Ray

AWS X-Ray traces requests through your application. A sampling rule decides how many requests it records, and a group collects the traces that match a filter.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                | Manages                        | Status       |
| :----------------------------------- | :----------------------------- | :----------- |
| [`XRaySamplingRule`](#sampling-rule) | Which requests X-Ray records   | **Untested** |
| [`XRayGroup`](#group)                | The traces that match a filter | **Untested** |

X-Ray is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-xray")
```

Import the classes from the path of the service, `@notation/aws/resources/xray`.

## Sampling rule

This records the first 5 checkout requests of each second, and 10% of the others:

```ts [infra/tracing.ts]
import { XRaySamplingRule } from "@notation/aws/resources/xray";

export const checkout = new XRaySamplingRule("xray:checkout", {
  config: {
    RuleName: "checkout",
    Priority: 100,
    ReservoirSize: 5,
    FixedRate: 0.1,
    ServiceName: "shop",
    ServiceType: "*",
    Host: "*",
    HTTPMethod: "POST",
    URLPath: "/checkout",
    ResourceARN: "*",
    Version: 1,
  },
});
```

`*` stands for any text, and `?` for one character. X-Ray uses the matching rule with the lowest `Priority`. The X-Ray SDK uses only rules with `ResourceARN: "*"` and without `Attributes`.

`RuleName` is the key of the rule. Don't set `RuleARN`, because X-Ray takes either a name or an ARN. Deploy refuses a change of `RuleName`, `RuleARN` and `Version`. It also refuses to remove `SamplingRateBoost`, because AWS doesn't say how to do that.

Deploy refuses a rule that already exists, such as the built-in rule `Default`. If someone else creates a rule with the same name during the deploy, deploy might take it over.

## Group

This collects the slow traces of a service, and lets X-Ray look for anomalies in them:

```ts [infra/tracing.ts]
import { XRayGroup } from "@notation/aws/resources/xray";

export const slow = new XRayGroup("xray:slow", {
  config: {
    GroupName: "slow-checkout",
    FilterExpression: 'service("shop") AND responsetime > 5',
    InsightsConfiguration: {
      InsightsEnabled: true,
      NotificationsEnabled: false,
    },
  },
});
```

`InsightsEnabled` turns on insights, and `NotificationsEnabled` sends them to Amazon EventBridge. Notifications need insights. `FilterExpression`, `InsightsConfiguration` and `Tags` are optional.

A new filter applies only to later traces. Earlier ones stay in the group, so its graph can show traces of both filters.

`GroupName` is the key of the group, and is case-sensitive and fixed. To change it, declare another group with a new ID, then remove the old one. An account can have 25 groups in a region.

Deploy refuses to remove `FilterExpression` or `InsightsConfiguration`, because AWS doesn't say what happens then. To turn insights off, set both of its values to `false`.

Deploy refuses a group that already exists, such as the built-in group `Default`. If someone else creates a group with the same name during the deploy, deploy might take it over.

## Permissions

| Resource      | Permissions of `xray`                                                                |
| :------------ | :----------------------------------------------------------------------------------- |
| Sampling rule | `CreateSamplingRule`, `GetSamplingRules`, `UpdateSamplingRule`, `DeleteSamplingRule` |
| Group         | `CreateGroup`, `GetGroups`, `UpdateGroup`, `DeleteGroup`                             |

Both also need `ListTagsForResource`, `TagResource` and `UntagResource`.
