# AWS X-Ray

AWS X-Ray traces requests through your application. A sampling rule decides how many requests it records.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                | Manages                      | Status       |
| :----------------------------------- | :--------------------------- | :----------- |
| [`XRaySamplingRule`](#sampling-rule) | Which requests X-Ray records | **Untested** |

X-Ray is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-xray")
```

Import the class from the path of the service, `@notation/aws/resources/xray`.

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

## Permissions

Deploy needs `CreateSamplingRule`, `GetSamplingRules`, `UpdateSamplingRule`, `DeleteSamplingRule`, `ListTagsForResource`, `TagResource` and `UntagResource` of `xray`.
