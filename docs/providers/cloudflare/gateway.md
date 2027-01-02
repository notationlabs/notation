# Gateway

Cloudflare Gateway filters the DNS queries and web traffic of your organization's devices. Notation manages the parts that policies and devices share. It has no resource for Gateway policies or DNS locations, so create them in the Cloudflare dashboard.

DNS locations have no resource because Cloudflare reports a deleted location as an invalid request instead of a missing resource, and returns some settings in another form than it received them. Deploy can't yet handle either.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`GatewayList`](#declare-a-list) | A set of values, such as hostnames or email addresses | |
| [`GatewayTrafficProfile`](#traffic-profile) | An expression that several policies use | **Untested** |
| [`GatewayProxyEndpoint`](#proxy-endpoint) | An address that browsers use as their proxy | **Untested** |
| [`GatewayPacFile`](#pac-file) | A file that tells browsers which proxy to use | **Untested** |

> **Untested resources only follow Cloudflare's documentation.** Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Zero Trust Write** permission on the account (see [Cloudflare Overview](./overview.md)).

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

A Gateway policy refers to a list inside its `Traffic` or `Identity` expression. Cloudflare's documentation has the [syntax](https://developers.cloudflare.com/cloudflare-one/reusable-components/lists/).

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

## Traffic profile

**Untested.** A traffic profile is a named expression. When you change it, every policy that uses the profile changes too:

```ts [infra/profiles.ts]
import { deployment } from "@notation/core";
import { gateway } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const games = new gateway.GatewayTrafficProfile("profile:games", {
  config: {
    TrafficProfileName: `${app}--${stage}--games`,
    Expression: 'any(dns.domains[*] == "games.example.com")',
  },
});
```

**An update can undo a stricter `Expression` that someone set in the dashboard.** Each update sends the one in your code. If you also changed the code of the resource, plan doesn't show this. See [Changes that an update can undo](../../core/reconciliation.md#changes-that-an-update-can-undo).

The name must be unique in the account, and capitals don't make a difference. Cloudflare refuses a new expression that would break a policy that uses the profile. It also refuses to delete a profile that a policy uses, so remove it from your policies first.

## Proxy endpoint

**Untested.** A proxy endpoint lets browsers send their traffic to Gateway without a client on the device. Only the source addresses in `Ips` can use this one:

```ts [infra/proxy.ts]
export const officeProxy = new gateway.GatewayProxyEndpoint("proxy:office", {
  config: {
    ProxyEndpointName: `${app}--${stage}--office`,
    Kind: "ip",
    Ips: ["203.0.113.0/24"],
  },
});
```

Cloudflare gives the endpoint a subdomain. Copy it from the dashboard, because Notation has no output for it. Browsers connect to `<subdomain>.proxy.cloudflare-gateway.com`.

**Use only `Kind: "ip"`, with at least one range.** An endpoint of the kind `"identity"` must have no `Ips`, and Notation always sends them. Cloudflare also doesn't document what an empty list allows.

A delete loses the subdomain. A new endpoint gets another one, and you have to change every browser that used the old one. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete.

## PAC file

**Untested.** A PAC file is a JavaScript file that a browser downloads to find out which proxy to use. Cloudflare hosts it for you:

```ts [infra/proxy.ts]
export const officePac = new gateway.GatewayPacFile("pac:office", {
  config: {
    PacFileName: `${app}--${stage}--office`,
    Description: "Sends the office's traffic through Gateway",
    Slug: `${app}-${stage}-office`, // ← the end of the URL
    Contents: `function FindProxyForURL(url, host) {
  return "HTTPS <subdomain>.proxy.cloudflare-gateway.com:443";
}`,
  },
});
```

The URL is `https://pac.cloudflare-gateway.com/<account ID>/<slug>`. Set `Slug`, so that you know the URL and a new file can have the same one. Without it, Cloudflare chooses the slug and you have to copy the URL from the dashboard.

Deploy refuses a new `Slug`, and doesn't notice if the live one differs from your code. Browsers can take some minutes to use new `Contents`, or longer if they keep a copy. While the file is deleted, browsers can't download it, so deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete.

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

`gateway.GatewayTrafficProfile`, `gateway.GatewayProxyEndpoint` and `gateway.GatewayPacFile` also derive `AccountId`, and can't move to another account. Deploy never looks for an existing one. If it stops while it creates one, the next deploy creates it again and prints a warning. Delete the extra one in the dashboard. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

`gateway.GatewayTrafficProfile` outputs `TrafficProfileId`:

| Parameter | Description |
| :--- | :--- |
| `TrafficProfileName` | Required name of 1 to 200 characters |
| `Expression` | Required expression of at most 4,096 bytes. It can't use another profile |
| `Description` | What the profile is for. Deploy clears it when you remove it |

`gateway.GatewayProxyEndpoint` outputs `ProxyEndpointId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `ProxyEndpointName` | Name |
| `Kind` | Immutable. `"ip"` |
| `Ips` | List of ranges that can connect, at most 2,000. The shortest prefix is `/8` for IPv4 and `/32` for IPv6 |

`gateway.GatewayPacFile` outputs `PacFileId`:

| Parameter | Description |
| :--- | :--- |
| `PacFileName` | Required name |
| `Description` | Required description |
| `Contents` | Required JavaScript of at most 256 KB |
| `Slug` | Immutable end of the URL |
