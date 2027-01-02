# Cloudforce One

Cloudforce One is Cloudflare's threat intelligence team and service. Its Threat Signals collect articles about threats. A skill is a prompt that an AI model runs on these articles, and its answer has the shape that you describe. Cloudforce One can also watch a domain for leaked credentials.

> **These resources are Untested.** Notation's test account doesn't have Cloudforce One, so the resources only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them, and change a skill in place.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CloudforceOneSkill`](#skill) | A prompt that runs on threat articles | **Untested** |
| [`CloudforceOneMonitoredDomain`](#monitored-domain) | A domain that is watched for leaked credentials | **Untested** |

Skills of your own aren't available to free Threat Signals accounts. Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Cloudforce One Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Skill

Declare a skill with `cloudforceOne.CloudforceOneSkill` from `@notation/cloudflare/resources`. This skill lists the products that an article names:

```ts [infra/threats.ts]
import { cloudforceOne } from "@notation/cloudflare/resources";

export const products = new cloudforceOne.CloudforceOneSkill("skill:products", {
  config: {
    SkillName: "Affected products",
    Prompt: "List the software products that the article says are affected.",
    OutputSchema: JSON.stringify({
      type: "object",
      properties: { products: { type: "array", items: { type: "string" } } },
      required: ["products"],
    }),
  },
});
```

`OutputSchema` is a JSON Schema as a string. Deploy changes `SkillName`, `Prompt` and `OutputSchema` in place. `SkillType` is a label that can't change, so deploy refuses a new one.

> **Deleting a skill also deletes the outputs that it stored on articles.** Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete.

A new skill is active, and the account has a limit of active skills. Notation doesn't manage whether a skill is active, or its `config` value. Assign the skill to a feed and turn it off in Cloudflare. It isn't known whether Cloudflare keeps these two settings when deploy changes a skill, so check them after such a deploy.

If a deploy stops while it creates a skill, the next deploy creates it again and prints a warning. Delete the one that Notation doesn't know about in Cloudflare. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Monitored domain

A monitored domain makes Cloudforce One look for leaked credentials of that domain. Declare one with `cloudforceOne.CloudforceOneMonitoredDomain`:

```ts [infra/threats.ts]
export const shopDomain = new cloudforceOne.CloudforceOneMonitoredDomain(
  "monitor:shop",
  { config: { Domain: "example.com" } },
);
```

A monitored domain can't change, so deploy refuses a new `Domain`. Declare a second one, then remove the first. Removing one from your code stops the monitoring.

Deploy never takes over a domain that is already monitored. Cloudflare's API suggests that a second registration fails. If a deploy stops while it creates one, the next deploy can therefore fail too. Delete the registration in Cloudflare if it is yours, and deploy again.

## Reference

`cloudforceOne.CloudforceOneSkill` outputs `SkillId`. It derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and deploy refuses to move a skill to another account.

| Parameter | Description |
| :--- | :--- |
| `SkillName` | Required name of 1 to 100 characters |
| `Prompt` | Required instructions of 1 to 4000 characters |
| `OutputSchema` | Required JSON Schema, as a string of 1 to 4096 characters |
| `SkillType` | Immutable label, `"summary"` or `"tags"`. It doesn't change what the skill does |

`cloudforceOne.CloudforceOneMonitoredDomain` outputs `MonitoredDomainId`. It derives `AccountId` in the same way:

| Parameter | Description |
| :--- | :--- |
| `Domain` | Required, immutable domain |
