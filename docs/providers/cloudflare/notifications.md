# Notifications

Cloudflare can send an alert when something happens in your account, such as an attack or an expiring certificate. Notation manages the webhooks that alerts go to. A notification policy decides which alerts to send, and you create it in the Cloudflare dashboard.

Deploying a webhook requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Notifications Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Declare a webhook

Declare a webhook with `notifications.NotificationsWebhook` from `@notation/cloudflare/resources`. This one sends alerts to a server of your own:

```ts [infra/alerts.ts]
import { deployment } from "@notation/core";
import { notifications } from "@notation/cloudflare/resources";
import { sources } from "@notation/std/resources";

const { app, stage } = deployment();

const alertsSecret = new sources.Env("alerts-secret", {
  config: { key: "ALERTS_SECRET" },
});

export const alerts = new notifications.NotificationsWebhook("webhook:alerts", {
  config: {
    WebhookName: `${app}--${stage}--alerts`,
    Url: "https://alerts.example.com/cloudflare",
    Secret: alertsSecret.credentials.value, // ← sent as cf-webhook-auth
    Headers: [{ name: "X-Stage", value: stage }],
  },
});
```

**The URL must already work.** Cloudflare sends it a test request when deploy creates the webhook, and refuses the webhook if the request fails. A new Worker can answer with a 404 for a few seconds, so deploy again if the webhook of a Worker fails on the first deploy.

Then pick the webhook in a notification policy in the dashboard. The output `WebhookId` is its ID for [Cloudflare's API](https://developers.cloudflare.com/api/resources/alerting/).

The URL of a service such as Slack or Discord contains a credential. Read such a URL from a source too, as the example does for the secret. Plans hide `Url`, `Secret` and the values of `Headers`.

## Change a webhook

Deploy changes `WebhookName` and `Headers` in place, and sets them back if someone changed them outside Notation.

- **A new `Url` or `Secret`** needs a new webhook with another ID, so deploy refuses it. Declare a second webhook, use it in your policies, then remove the first one. Deploy doesn't notice if they differ from your code.
- **The value of a secret header** is never returned by Cloudflare, so deploy can't notice a change to it.
- **A new `CLOUDFLARE_ACCOUNT_ID`** always fails. Set it back, or deploy to another stage.

## Delete a webhook

Deploy deletes a webhook that you remove from your code, and [`notation destroy`](../../cli/destroy.md) deletes all of them. Both ask you to approve the loss of the ID first. Remove the webhook from your policies before you delete it, because they would no longer send alerts to it.

Names don't have to be unique, so deploy doesn't look for an existing webhook. If a deploy stops while it creates one, the next deploy creates another. Delete the one whose ID isn't the `WebhookId` of your deployment.

## Reference

`notifications.NotificationsWebhook` (`cloudflare/notifications/NotificationsWebhook`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `WebhookName` | Required name |
| `Url` | Immutable. Required URL. For a server of your own, it needs a public address and port 80 or 443 |
| `Secret` | Immutable. Sent in the header `cf-webhook-auth`, or in the form that the service expects. Datadog and Splunk need it |
| `Headers` | At most 10 headers as `{ name, value, secret? }`, for a server of your own. Cloudflare then treats a redirect as a failed delivery |

Set `secret: true` for a header whose value Cloudflare should hide, and for each value that comes from a source. Cloudflare requires it for `Authorization` and `CF-Access-Client-Secret`. It refuses some names, such as `Host`, `User-Agent` and most that start with `cf-`. The names and values can have 8 KiB in total.

The output `WebhookType` is the service that Cloudflare recognizes from the URL, such as `"slack"`, or `"generic"` for your own server.

Cloudflare allows 100 webhooks in an account without a paid zone.
