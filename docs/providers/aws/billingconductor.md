# AWS Billing Conductor

Billing Conductor shows the accounts of your organization their costs at prices that you set. It doesn't change what you pay AWS. A pricing rule is one of these prices.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production accounts first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                          | Manages                               | Status       |
| :--------------------------------------------- | :------------------------------------ | :----------- |
| [`BillingConductorPricingRule`](#pricing-rule) | A markup, a discount or a custom rate | **Untested** |

Billing Conductor is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-billingconductor")
```

Import the class from the path of the service, `@notation/aws/resources/billingconductor`.

Notation doesn't manage pricing plans, billing groups or custom line items. Create a pricing plan outside Notation, and add the ARN of the rule to it.

## Pricing rule

This rule adds 10% to the public prices of every service:

```ts [infra/billing.ts]
import { BillingConductorPricingRule } from "@notation/aws/resources/billingconductor";

export const markup = new BillingConductorPricingRule("billing:markup", {
  config: {
    Name: "shop-markup",
    Scope: "GLOBAL",
    Type: "MARKUP",
    ModifierPercentage: 10,
  },
});
```

| Parameter                                            | Description                                                                            |
| :--------------------------------------------------- | :------------------------------------------------------------------------------------- |
| `Name`                                               | Required. Unique in the account                                                        |
| `Scope`                                              | Required. `"GLOBAL"`, `"SERVICE"`, `"BILLING_ENTITY"` or `"SKU"`. Can't change         |
| `Type`                                               | Required. `"MARKUP"`, `"DISCOUNT"` or `"TIERING"`                                      |
| `ModifierPercentage`                                 | The markup or discount, rounded to 2 decimal places                                    |
| `Tiering`                                            | For `"TIERING"`, either `FreeTier` or `CustomTiers`                                    |
| `Service`, `UsageType`, `Operation`, `BillingEntity` | What the rule applies to if its scope isn't `"GLOBAL"`. Can't change                   |
| `Description`                                        | Free text                                                                              |
| `Tags`                                               | An object, such as `{ team: "finance" }`. Deploy removes a tag that isn't in your code |

Deploy refuses to remove `Description`, `ModifierPercentage` or `Tiering` once it is set, because AWS doesn't document how. Set another value instead.

Remove the rule from every pricing plan before you destroy it. The output `Arn` is the ARN of the rule.

## Permissions

Deploy needs the permissions `CreatePricingRule`, `ListPricingRules`, `UpdatePricingRule`, `DeletePricingRule`, `ListTagsForResource`, `TagResource` and `UntagResource` of `billingconductor`, in the account that pays for the organization.
