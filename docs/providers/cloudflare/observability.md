# Observability

Workers Observability collects the logs and errors of your Workers. It groups similar errors into an issue. An issue automation sends an issue to a [notification policy](https://developers.cloudflare.com/notifications/) when the issue meets a condition.

> `ObservabilityIssueAutomation` is **Untested**. It only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) an automation, even with `--override-loss-protection`. You can still change it in place or destroy it.

Deploying an automation requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Workers Observability Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Issue automation

Notation doesn't manage notification policies. Create one in the Cloudflare dashboard or with its API, and use its ID.

Declare an automation with `observability.ObservabilityIssueAutomation` from `@notation/cloudflare/resources`. This one reports an error of the Worker `orders` once it has happened 10 times:

```ts [infra/alerts.ts]
import { observability } from "@notation/cloudflare/resources";

export const ordersErrors = new observability.ObservabilityIssueAutomation(
  "automation:orders-errors",
  {
    config: {
      AutomationName: "Errors of the orders Worker",
      PolicyId: "0da2b59ef118439d8097bdfb215203c9",
      Service: "orders",
      AfterOccurrences: 10,
      Enabled: true,
    },
  },
);
```

**Set either `AfterOccurrences` or `AfterInactivitySeconds`.** Cloudflare doesn't document what it does with both or neither, and Notation doesn't check it.

Deploy changes every parameter in place, and removes one that you take out of your code. It deletes an automation without asking, because the automation contains no data. Cloudflare keeps the history of completed runs for 30 days.

## Reference

`observability.ObservabilityIssueAutomation` (`cloudflare/observability/ObservabilityIssueAutomation`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `PolicyId` | Required ID of the notification policy that receives the issue |
| `AfterOccurrences` | Runs once, when the issue has happened this many times |
| `AfterInactivitySeconds` | Runs when an issue returns after this many seconds, from 3,600 to 31,536,000 |
| `Service` | Name of the Worker, of at most 128 characters. Without it, the automation probably applies to all Workers of the account |
| `AutomationName` | Optional name of at most 200 characters |
| `Enabled` | Whether the automation runs. Cloudflare doesn't document the default |

The output `IssueAutomationId` is the ID that Cloudflare gives the automation. An account can have 50 automations.
