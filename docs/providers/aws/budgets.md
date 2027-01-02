# AWS Budgets

AWS Budgets compares what you spend with a limit that you set.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                      | Manages                    | Status       |
| :------------------------- | :------------------------- | :----------- |
| [`BudgetsBudget`](#budget) | A limit for costs or usage | **Untested** |

AWS Budgets is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-budgets")
```

Import the class from the path of the service, `@notation/aws/resources/budgets`.

## Budget

This sets a limit of 200 dollars a month for the whole account:

```ts [infra/costs.ts]
import { BudgetsBudget } from "@notation/aws/resources/budgets";

export const monthly = new BudgetsBudget("monthly-budget", {
  config: {
    AccountId: "123456789012",
    BudgetName: "monthly",
    BudgetType: "COST",
    TimeUnit: "MONTHLY",
    BudgetLimit: { Amount: "200", Unit: "USD" },
  },
});
```

**The budget doesn't send alerts by itself.** Notation doesn't manage its notifications or their subscribers. Add them in the AWS console. Deploy neither shows nor changes them, **but destroying the budget deletes them too**.

To limit only a part of the costs, set `FilterExpression` together with `Metrics`. `CostTypes` is the older choice, and AWS doesn't accept it together with these two.

- `AccountId` and `BudgetName` can't change. The other settings can, but deploy refuses to remove an optional one that you have set.
- If you set `CostTypes`, set every member of it. If you set `TimePeriod`, set both `Start` and `End`. AWS fills in the rest, and deploy would then see a change each time.
- After an update, AWS shows no calculated spend until it has new data.
- **Leave `IdentityCenterAttributes` out of `FilterExpression`**, also inside `And`, `Or` and `Not`. AWS treats these values as sensitive, and Notation would store them as plain text. Deploy refuses them only at the top level.
- Notation doesn't manage the tags of a budget.

## Permissions

Deploy needs `budgets:ViewBudget` and `budgets:ModifyBudget`.
