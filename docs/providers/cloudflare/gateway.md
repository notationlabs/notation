# Gateway

Cloudflare Gateway filters the DNS queries and web traffic of your organization's devices. A Gateway list is a set of values, such as hostnames or email addresses, that several policies can share. Notation manages the lists. It has no resource for the Gateway policies themselves.

Deploying a list requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Zero Trust Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Declare a list

Declare a list with `gateway.GatewayList` from `@notation/cloudflare/resources`. This list has the email addresses of a shop's support team:

```ts [infra/support.ts]
import { deployment } from "@notation/core";
import { gateway } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const supportTeam = new gateway.GatewayList("list:support", {
  config: {
    ListName: `${app}--${stage}--support`,
    Type: "EMAIL",
    Items: [
      { value: "ada@example.com", description: "Team lead" },
      { value: "sam@example.com" },
    ],
  },
});
```

`Items` is the whole list. Deploy removes an item that someone added in the dashboard, so keep every item in your code. The order of the items doesn't matter.

## Use a list in a policy

A policy refers to a list by its ID, which is the output `ListId`. This [Access policy](./access.md) lets in the support team:

```ts [infra/support.ts]
import { access } from "@notation/cloudflare/resources";

export const supportAccess = new access.AccessPolicy("policy:support", {
  config: {
    PolicyName: `${app}--${stage}--support`,
    Decision: "allow",
    Include: [{ email_list: { id: supportTeam.outputRef("ListId") } }], // ← the list's ID
  },
});
```

To use a list in a Gateway policy, select it by its name in the Cloudflare dashboard.

## Write the values

Cloudflare can store a value in another form than you wrote it. For example, it converts an internationalized hostname to Punycode. Deploy would then find a difference each time, so it refuses these values:

| `Type` | Write each value as |
| :--- | :--- |
| `"DOMAIN"` | A hostname in lowercase, without a wildcard. Write `bücher.example` as `xn--bcher-kva.example` |
| `"URL"` | A URL in ASCII. Write the hostname in Punycode, and percent-encode the path |
| `"EMAIL"` | An email address in lowercase |

Notation doesn't check the form of other types, such as `"IP"`. If each deploy plans to update the same list, compare its values with the dashboard, and write them in your code as the dashboard shows them.

## Change a list

Deploy changes the name, the description and the items in place. The list keeps its ID, so the policies that use it stay as they are.

Some changes fail:

- **No items.** Cloudflare keeps the old items when an update has none, so `Items` needs at least one.
- **A `Description` that you remove from your code.** It isn't known how Cloudflare clears it. Set it to another text instead.
- **A new `Type`.** It needs a new list, and the replace would delete the ID that your policies use. Declare a second list, move your policies to it, then remove the first list. Deploy doesn't notice if the type of a live list differs from your code.
- **A change to `CLOUDFLARE_ACCOUNT_ID`.** A list can't move to another account. Set it back, or deploy to another stage.

## Delete a list

Deploy deletes a list that you remove from your code, and [`notation destroy`](../../cli/destroy.md) deletes all of them. Both ask you to approve the loss of the list's ID and items first. Remove the list from your policies before you delete it.

A replace also deletes the ID, so `--replace` fails unless you also pass `--override-loss-protection` (see [`notation deploy`](../../cli/deploy.md)).

If someone deletes a list outside Notation, the next deploy creates a new one with another ID. Policies that Notation manages get the new ID. Update the others yourself.

## Lists that already exist

Deploy doesn't look for an existing list with the same name, and never takes one over.

When a deploy stops while it creates a list, the next deploy creates the list again and prints a warning. The account can then have a list that Notation doesn't manage. Delete the one whose ID isn't the `ListId` of your deployment.

## Reference

`gateway.GatewayList` (`cloudflare/gateway/GatewayList`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `ListName` | Required name of the list |
| `Type` | Required and immutable. `"SERIAL"`, `"URL"`, `"DOMAIN"`, `"EMAIL"`, `"IP"`, `"CATEGORY"`, `"LOCATION"`, `"DEVICE"` or `"AAGUID"` |
| `Items` | Required list of at least one item. Each item has a `value`, which must be unique in the list, and an optional `description` |
| `Description` | What the list is for |

The output `ListId` is the ID of the list.

Cloudflare allows 100 lists for an account by default. A list can have 1,000 items on a Standard account and 5,000 on an Enterprise account.
