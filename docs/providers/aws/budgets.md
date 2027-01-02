# AWS Budgets

AWS Budgets compares what you spend with a limit that you set.

> **This resource doesn't work yet.** Deploy can't create a budget. Before it creates one, it checks that the name is free. AWS answers that check with an error that Notation doesn't recognise, so the deploy fails and no budget is made. Until this is fixed, create your budgets in the AWS console.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                      | Manages                    | Status                        |
| :------------------------- | :------------------------- | :---------------------------- |
| [`BudgetsBudget`](#budget) | A limit for costs or usage | **Not working**, **Untested** |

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

**A budget can't have a filter here**, so it always covers the whole account or billing view. Deploy refuses `FilterExpression`, because it can hold values that AWS treats as sensitive, and Notation would store them as plain text. Don't add a filter in AWS either. An update sends a `FilterExpression` back as it was, but it doesn't send the metric that was chosen with it, so the budget might then count something else, or AWS might refuse the update. A change that someone makes to the filter during the update can be lost. An update might also remove the older `CostFilters`, and the budget would then count all costs.

To choose which kinds of costs count, such as taxes or refunds, set `CostTypes`. AWS describes `Metrics` only together with a filter, so it might refuse `Metrics` here. It doesn't accept both settings in the same budget.

- `AccountId` and `BudgetName` can't change. The other settings can, but deploy refuses to remove an optional one that you have set.
- If you set `CostTypes`, set every member of it. If you set `TimePeriod`, set both `Start` and `End`. AWS fills in the rest, and deploy would then see a change each time.
- After an update, AWS shows no calculated spend until it has new data.
- Notation doesn't manage the tags of a budget.

## Permissions

Deploy needs `budgets:ViewBudget` and `budgets:ModifyBudget`.
