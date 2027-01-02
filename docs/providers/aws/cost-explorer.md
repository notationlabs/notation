# AWS Cost Explorer

Cost Explorer shows what you spend on AWS. A cost category groups these costs by your own rules, such as by team or product.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                        | Manages                          | Status       |
| :------------------------------------------- | :------------------------------- | :----------- |
| [`CostExplorerCostCategory`](#cost-category) | Rules that put costs into groups | **Untested** |

Cost Explorer is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cost-explorer")
```

Import the class from the path of the service, `@notation/aws/resources/cost-explorer`.

## Cost category

This puts the costs of two accounts under "Shop", and all others under "Other":

```ts [infra/costs.ts]
import { CostExplorerCostCategory } from "@notation/aws/resources/cost-explorer";

export const products = new CostExplorerCostCategory("products", {
  config: {
    Name: "Product",
    RuleVersion: "CostCategoryExpression.v1",
    EffectiveStart: "2027-01-01T00:00:00Z",
    Rules: [
      {
        Value: "Shop",
        Rule: {
          Dimensions: {
            Key: "LINKED_ACCOUNT",
            Values: ["123456789012", "210987654321"],
            MatchOptions: ["EQUALS"],
          },
        },
      },
    ],
    DefaultValue: "Other",
  },
});
```

**`EffectiveStart` is the first day of a month**, from 12 months ago to the current month. AWS checks it again with every update. So if you change a rule a long time later, also move `EffectiveStart` to a month that AWS still accepts.

- `Name` can't change.
- You can change `DefaultValue` and `SplitChargeRules`, but not remove them.
- Deploy doesn't wait until AWS has applied the rules to your costs, which can take up to 24 hours.
- `ResourceTags` is an object, such as `{ team: "finance" }`. Deploy removes a tag that isn't in your code.

After a destroy, AWS no longer groups your costs by the category. Check first whether a report or budget uses it.

## Permissions

Deploy needs `CreateCostCategoryDefinition`, `DescribeCostCategoryDefinition`, `UpdateCostCategoryDefinition`, `DeleteCostCategoryDefinition`, `ListTagsForResource`, `TagResource` and `UntagResource` of `ce`.
