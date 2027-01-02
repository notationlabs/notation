# Email Routing

Cloudflare Email Routing receives the mail for a domain in a Cloudflare zone. A routing rule decides what happens to the mail for an address. It can forward the mail to another mailbox, give it to a Worker or drop it.

Deploying a rule requires a `CLOUDFLARE_API_TOKEN` with the **Email Routing Rules Write** permission on the zone (see [Cloudflare Overview](./overview.md)).

Notation manages the rules, but not the rest of Email Routing. In the Cloudflare dashboard, turn on Email Routing for the zone first. To forward mail, also add the mailbox as a destination address. Cloudflare sends it a message, and the owner of the mailbox has to confirm the address. Until then, Cloudflare refuses a rule that forwards to it.

## Forward an address

This rule forwards the mail for the shop's support address to a mailbox of the team:

```ts [infra/email.ts]
import { emailRouting } from "@notation/cloudflare/resources";

export const supportMail = new emailRouting.EmailRoutingRule("rule:support", {
  config: {
    ZoneId: "<zone ID>",
    RuleName: "Support mailbox",
    Matchers: [{ type: "literal", field: "to", value: "support@example.com" }],
    Actions: [{ type: "forward", value: ["team@mailbox.example"] }],
  },
});
```

A rule has exactly one matcher and one action. To forward mail to several mailboxes, give it to a Worker.

| Action | Effect |
| :--- | :--- |
| `{ type: "forward", value: ["<address>"] }` | Forwards the mail to a confirmed destination address |
| `{ type: "worker", value: ["<script name>"] }` | Calls the email handler of a deployed Worker |
| `{ type: "drop" }` | Deletes the mail |

If several rules have the same address, only the first one handles the mail. Deploy never takes over an existing rule, so check the dashboard for a rule with your address before the first deploy.

## Change or delete a rule

Deploy changes a rule in place, except for its `ZoneId`. It also sets the rule back if someone changed it in the dashboard. To move a rule to another zone, declare a new rule there and remove the old one. Cloudflare stores the address of a matcher in lowercase, so deploy ignores its case.

**When you delete or turn off a rule, mail for its address goes to the catch-all rule of the zone. Without an active catch-all rule, Cloudflare rejects the mail.** Deploy deletes a rule without asking you to approve a loss, because you can create it again. It refuses to [replace](../../core/reconciliation.md#replacement) one, for example with `--replace`, unless you also pass [`--override-loss-protection`](../../cli/deploy.md). A replacement deletes the rule first, and Cloudflare can reject mail before the new rule exists.

The live test covers rules for one address that drop the mail or give it to a Worker, in a zone where Email Routing is off. It doesn't cover the delivery of mail, `forward`, a matcher for every address, `Source` or `OwnerWorkerTag`.

## Reference

`emailRouting.EmailRoutingRule` (`cloudflare/email-routing/EmailRoutingRule`) outputs `RuleId`:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Required, immutable ID of the zone |
| `RuleName` | Required name of at most 256 characters |
| `Matchers` | Required list with one matcher. `{ type: "literal", field: "to", value }` matches an address, and `{ type: "all" }` matches every address |
| `Actions` | Required list with one action. Its value has at most 90 characters |
| `Enabled` | Whether the rule is active, by default `true` |
| `Priority` | Number from 0, by default `0` |
| `Source` | `"api"` by default. `"wrangler"` hands the rule to Wrangler, which can then change or delete it |
| `OwnerWorkerTag` | Tag of the Worker that owns the rule, required with the source `"wrangler"`. Cloudflare doesn't return it, so deploy can't notice a change outside Notation |

Leave out `Source` and `OwnerWorkerTag` if Notation manages the rule. A zone can have 200 rules.
