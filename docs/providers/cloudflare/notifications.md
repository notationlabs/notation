# Notifications

Cloudflare can send an alert when something happens in your account, such as an attack or an expiring certificate. Notation manages the webhooks that alerts go to, and the [notification policies](#notification-policy) that decide which alerts to send.

Deploying either of them requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Notifications Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Declare a webhook

Set the environment variable `ALERTS_TOKEN` to a secret that your server knows. Then declare a webhook with `notifications.NotificationsWebhook` from `@notation/cloudflare/resources`. This one sends alerts to a server of your own, which checks the header `X-Alerts-Token`:

```ts [infra/alerts.ts]
import { deployment } from "@notation/core";
import { notifications } from "@notation/cloudflare/resources";
import { sources } from "@notation/std/resources";

const { app, stage } = deployment();

const alertsToken = new sources.Env("alerts-token", {
  config: { key: "ALERTS_TOKEN" },
});

export const alerts = new notifications.NotificationsWebhook("webhook:alerts", {
  config: {
    WebhookName: `${app}--${stage}--alerts`,
    Url: "https://alerts.example.com/cloudflare",
    Headers: { "X-Stage": stage },
    SecretHeaders: { "X-Alerts-Token": alertsToken.credentials.value },
  },
});
```

**The URL must already work.** Cloudflare sends it a test request when deploy creates the webhook, and refuses the webhook if the request fails. A new Worker can answer with a 404 for a few seconds, so deploy again if the webhook of a Worker fails on the first deploy.

Then pick the webhook in a [notification policy](#notification-policy). The output `WebhookId` is its ID for [Cloudflare's API](https://developers.cloudflare.com/api/resources/alerting/).

## Keep secrets out of state

Plans hide `Url`, `Secret` and the values of all headers, and state doesn't contain them:

- **A value in `SecretHeaders` can come from a [source](../../core/secrets.md).** State has only its version, and deploy can change it in place. Use this for a server of your own, as the example does.
- **`Url` and `Secret`** can't take a credential from a source, because Cloudflare can't change them on an existing webhook. Plan and deploy refuse it. State has a [hash](../../core/state.md#secret-values) of both, and of a header value that you write as a plain string.

The URL of a service such as Slack or Discord contains a credential. Read it from the environment to keep it out of your code:

```ts [infra/alerts.ts]
export const slackAlerts = new notifications.NotificationsWebhook("webhook:slack", {
  config: {
    WebhookName: `${app}--${stage}--slack`,
    Url: process.env.SLACK_WEBHOOK_URL!, // ← saved in state
  },
});
```

Set the variable wherever you run `plan` or `deploy`. Pass `Secret` in the same way for a service that needs it, such as Datadog. If its variable isn't set, deploy creates the webhook without a secret and reports no error.

## Change a webhook

Deploy changes `WebhookName`, `Headers` and `SecretHeaders` in place, and sets them back if someone changed them outside Notation.

- **A new `Url` or `Secret`** needs a new webhook with another ID, so deploy refuses it. Declare a second webhook, use it in your policies, then remove the first one. Deploy doesn't notice if they differ from your code.
- **The value of a secret header** is never returned by Cloudflare, so deploy can't notice a change to it. If someone removed the header, deploy adds it again with its value. Deploy stops if another header changes in your code at the same time and the value comes from a source that didn't change. The error says how to continue.
- **A new `CLOUDFLARE_ACCOUNT_ID`** always fails. Set it back, or deploy to another stage.

## Delete a webhook

Deploy deletes a webhook that you remove from your code, and [`notation destroy`](../../cli/destroy.md) deletes all of them. Both ask you to approve the loss of the ID first. Remove the webhook from your policies before you delete it, because they would no longer send alerts to it.

Names don't have to be unique, so deploy doesn't look for an existing webhook. If a deploy stops while it creates one, the next deploy creates another. Delete the one whose ID isn't the `WebhookId` of your deployment.

## Notification policy

A policy connects a kind of alert to the places that it goes to. This one tells the webhook above and a mailbox about an expiring certificate:

```ts [infra/alerts.ts]
export const certificates = new notifications.NotificationPolicy(
  "policy:certificates",
  {
    config: {
      PolicyName: `${app}--${stage}--certificates`,
      AlertType: "universal_ssl_event_type",
      Enabled: true,
      Mechanisms: {
        email: [{ id: "ops@example.com" }],
        webhooks: [{ id: alerts.outputRef("WebhookId") }],
      },
    },
  },
);
```

Which alerts exist depends on your plan. Some need `Filters`, such as the zones of an attack alert. Cloudflare checks this during the deploy.

Deploy changes everything in place, and replaces `Filters` and `Mechanisms` as a whole. It refuses to remove `Filters` or `AlertInterval` once they are set, because Cloudflare doesn't document what its update then does. If your code leaves one of them out, and someone sets it in the dashboard, deploy doesn't notice it, and an update keeps it. An update that changes `AlertType` removes it, because both depend on the type.

A policy belongs to the account that created it, so deploy refuses to move it to another `CLOUDFLARE_ACCOUNT_ID`. Nothing else replaces a policy, unless you pass [`--replace`](../../cli/deploy.md). Deploy then deletes the policy first, so **you miss the alerts that Cloudflare sends before the new policy exists**.

**A deleted policy sends no more alerts**, and deploy deletes it without asking. Deploy never searches for an existing policy to take over. If a deploy stops while it creates one, the next deploy creates it again and prints a warning. Delete the one that Notation doesn't know about in Cloudflare. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

The live test covers a policy that is off, with `Filters`, an email address and a webhook. It doesn't cover `AlertInterval`, PagerDuty, or whether an alert arrives.

## Reference

`notifications.NotificationsWebhook` (`cloudflare/notifications/NotificationsWebhook`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `WebhookName` | Required name |
| `Url` | Immutable. Required URL, saved in state. For a server of your own, it needs a public address and port 80 or 443 |
| `Secret` | Immutable. Saved in state. Sent in the header `cf-webhook-auth`, or in the form that the service expects. Datadog and Splunk need it |
| `Headers` | Header values by name, for a server of your own |
| `SecretHeaders` | The same, for values that Cloudflare should hide |

Use `SecretHeaders` for each value that comes from a source. Cloudflare requires it for `Authorization` and `CF-Access-Client-Secret`. A webhook can have at most 10 headers, with 8 KiB of names and values in total, and a name can be in only one of the two params. Cloudflare refuses some names, such as `Host`, `User-Agent` and most that start with `cf-`. If a webhook has any headers, Cloudflare treats a redirect as a failed delivery.

The output `WebhookType` is the service that Cloudflare recognizes from the URL, such as `"slack"`, or `"generic"` for your own server.

Cloudflare allows 100 webhooks in an account without a paid zone.

`notifications.NotificationPolicy` (`cloudflare/notifications/NotificationPolicy`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, outputs `PolicyId`, and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `PolicyName` | Required name |
| `AlertType` | Required event, such as `"universal_ssl_event_type"`. Your editor suggests the values |
| `Enabled` | Required. Whether the policy sends alerts |
| `Mechanisms` | Required. `{ email, webhooks, pagerduty }`, each a list of `{ id }`. The `id` of an email is its address |
| `Filters` | Limits the alerts, such as `{ zones: ["<zone ID>"] }`. Each filter is a list |
| `AlertInterval` | How often to repeat an alert for the same incident. Not every type supports it |
| `Description` | Description |
