# Notifications

Cloudflare Notifications tells you about events in your account, such as an incident or an expiring certificate. A policy says which event to report and where to send the message. Notation manages the policies.

Deploying a policy requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Notifications Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Declare a policy

Declare a policy with `notifications.NotificationsPolicy` from `@notation/cloudflare/resources`. This policy sends an email when Cloudflare has a serious incident:

```ts [infra/alerts.ts]
import { deployment } from "@notation/core";
import { notifications } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const incidents = new notifications.NotificationsPolicy(
  "policy:incidents",
  {
    config: {
      PolicyName: `${app}--${stage}--incidents`,
      AlertType: "incident_alert",
      Enabled: true,
      Filters: {
        incident_impact: ["INCIDENT_IMPACT_MAJOR", "INCIDENT_IMPACT_CRITICAL"],
      },
      Mechanisms: { email: [{ id: "oncall@example.com" }] },
    },
  },
);
```

`AlertType` is the event. Your plan decides which types you can use. `Filters` narrows the event down, and each type accepts other filters. A few types need some, such as `total_spend_dollars` for `billing_budget_alert`. Notation doesn't check which filters go with a type, so Cloudflare refuses a wrong combination when you deploy.

`Mechanisms` lists the destinations under `email`, `webhooks` and `pagerduty`. The `id` of an email destination is the address. Notation doesn't manage webhooks and PagerDuty connections, so create them in the Cloudflare dashboard and use their IDs.

## Change or delete a policy

Deploy changes every parameter in place, and sets a parameter back if someone changed it outside Notation. To pause a policy, set `Enabled: false`.

When you remove `AlertInterval`, `Description` or `Filters` from your code, deploy sends an empty value. **A policy without `Filters` reports every event of its type.** Deploy doesn't notice when someone sets one of these three outside Notation and your code leaves it out.

A policy contains no data, so deploy deletes it without asking when you remove it from your code. If an [issue automation](./observability.md) uses the policy, remove the automation first.

A new policy can take a few seconds to appear in Cloudflare's API, so deploy waits for it. If you stop a deploy in that time and then run `notation destroy`, check in the dashboard that the policy is gone.

A change to `CLOUDFLARE_ACCOUNT_ID` always fails. Set it back, or deploy to another stage.

## Reference

`notifications.NotificationsPolicy` (`cloudflare/notifications/NotificationsPolicy`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `PolicyName` | Required name. It doesn't have to be unique |
| `AlertType` | Required event, such as `"incident_alert"` or `"tunnel_health_event"` |
| `Enabled` | Required. Whether the policy sends messages |
| `Mechanisms` | Required destinations, as `{ email, webhooks, pagerduty }`. Each is a list of `{ id }` |
| `Filters` | Optional limits on the events. The keys depend on `AlertType` |
| `AlertInterval` | Optional time until Cloudflare reports the same incident again. Some types don't support it |
| `Description` | Optional description |

The output `PolicyId` is the ID that Cloudflare gives the policy.
