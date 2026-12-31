# Tunnels

A Cloudflare tunnel connects a private server to Cloudflare. You run Cloudflare's program `cloudflared` next to the server. It opens a connection out to Cloudflare, so the server needs no public address and no open port. Notation manages the tunnel and the routes that send traffic into it. You run `cloudflared` yourself.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Cloudflare Tunnel Write** permission on the account (see [Cloudflare Overview](./overview.md)).

| Class | Manages |
| :--- | :--- |
| [`Tunnel`](#tunnel) | The tunnel that `cloudflared` connects to |
| [`TunnelVirtualNetwork`](#virtual-network) | A separate space of private addresses |
| [`TunnelRoute`](#route) | The private address range that a tunnel serves |
| [`TunnelHostnameRoute`](#hostname-route) | The private hostname that a tunnel serves |

## Tunnel

`cloudflared` proves that it may serve a tunnel with the tunnel's secret. Choose the secret yourself. This command makes one:

```sh
openssl rand -base64 32
```

Set the environment variable `OFFICE_TUNNEL_SECRET` to the secret where you run deploy, and declare the tunnel with `tunnels.Tunnel` from `@notation/cloudflare/resources`:

```ts [infra/office.ts]
import { deployment } from "@notation/core";
import { tunnels } from "@notation/cloudflare/resources";
import { sources } from "@notation/std/resources";

const { app, stage } = deployment();

const tunnelSecret = new sources.Env("office-tunnel-secret", {
  config: { key: "OFFICE_TUNNEL_SECRET" },
});

export const officeTunnel = new tunnels.Tunnel("tunnel:office", {
  config: {
    TunnelName: `${app}--${stage}--office`,
    TunnelSecret: tunnelSecret.credentials.value,
  },
});
```

`TunnelName` must be unique in the account. The output `TunnelId` is the ID that Cloudflare gives the tunnel.

To connect the server, give `cloudflared` a credentials file with your account ID, the secret and the `TunnelId`:

```json [office.json]
{
  "AccountTag": "<account ID>",
  "TunnelSecret": "<secret>",
  "TunnelID": "<TunnelId>"
}
```

```sh
cloudflared tunnel --credentials-file office.json run <TunnelId>
```

To publish a web application, also point a [DNS record](./dns.md) of the same account at the tunnel, and set the application's address in the configuration of `cloudflared`:

```ts [infra/office.ts]
import { dns } from "@notation/cloudflare/resources";
import { text } from "@notation/resource";

export const wiki = new dns.DNSRecord("record:wiki", {
  config: {
    ZoneId: "023e105f4ecef8ad9ca31a8372d0c353",
    Type: "CNAME",
    RecordName: "wiki.example.com",
    Content: text`${officeTunnel.outputRef("TunnelId")}.cfargotunnel.com`,
    Proxied: true, // ← required for a tunnel
  },
});
```

Deploy changes the name and the secret in place. When you change the secret, give `cloudflared` the new one too. Cloudflare never returns the secret, so deploy can't notice a secret that someone changed outside Notation.

- **A new `ConfigSrc`** needs a new tunnel, so deploy refuses it. The new tunnel would have another `TunnelId`. Declare a second tunnel instead, move the routes and records to it, and then remove the first one. Deploy doesn't notice if the `ConfigSrc` of a live tunnel differs from your code.
- **A delete** loses the `TunnelId` and the secret's access to it, so deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve it. Stop `cloudflared` first. Cloudflare refuses to delete a tunnel that still has private routes, including routes that you made outside Notation.

## Virtual network

Two offices can both use the addresses `10.0.0.0/16`. A virtual network keeps them apart, because each virtual network has its own routes. This one is for the first office:

```ts [infra/office.ts]
export const officeNetwork = new tunnels.TunnelVirtualNetwork("network:office", {
  config: {
    VirtualNetworkName: `${app}--${stage}--office`,
    Comment: "Office in Leeds",
  },
});
```

`VirtualNetworkName` must be unique in the account. `Comment` is required, but it can be `""`.

> **`IsDefaultNetwork: true` changes a setting of the whole account.** The account has one default network, and this network takes the place of the current one. Notation doesn't put the old default back when you remove the parameter or the network. Set the default network in only one deployment.

Deploy changes a virtual network in place. A delete loses the `VirtualNetworkId`, so it needs your approval. Cloudflare refuses to delete a virtual network that still has routes.

## Route

A route sends the traffic for a range of private addresses through a tunnel. This one serves the office's addresses:

```ts [infra/office.ts]
export const officeRoute = new tunnels.TunnelRoute("route:office", {
  config: {
    Network: "10.0.0.0/16",
    TunnelId: officeTunnel.outputRef("TunnelId"),
    VirtualNetworkId: officeNetwork.outputRef("VirtualNetworkId"),
  },
});
```

`Network` is an IPv4 or IPv6 range with its prefix length. Write the first address of the range, and write IPv6 in lowercase and in its shortest form. For example, write `10.0.0.0/16`, not `10.0.0.7/16`. If Cloudflare saves the range in another form, every deploy tries to change it back.

`VirtualNetworkId` is required. To use the account's default network, copy its ID from the Cloudflare dashboard.

Deploy changes a route in place. When you remove the route, clients can no longer reach the addresses through the tunnel.

## Hostname route

A hostname route sends the traffic for a private hostname through a tunnel, so you don't need to know the server's address:

```ts [infra/office.ts]
export const payrollRoute = new tunnels.TunnelHostnameRoute("route:payroll", {
  config: {
    Hostname: "payroll.internal",
    MatchType: "exact", // ← without it, the route also serves subdomains
    TunnelId: officeTunnel.outputRef("TunnelId"),
  },
});
```

Write `Hostname` in lowercase, without a wildcard or a dot at either end. An IP address isn't allowed. When several routes match a hostname, Cloudflare uses the exact one first, and then the one with the longest matching suffix.

An account can have one route for each hostname, whatever its `MatchType`. Deploy changes the route in place.

## Resources that already exist

Deploy never takes over an existing tunnel, virtual network or route. The create fails if the account already has a tunnel or virtual network with the name, a route for the range in the virtual network, or a route for the hostname.

The same error appears when an earlier deploy stopped while it created the resource. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

If someone deletes one of these resources outside Notation, the next deploy creates a new one with a new ID. Your credentials file then needs the new `TunnelId`.

## Reference

Every class derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. None of these resources can move to another account, so deploy refuses a change to it.

`tunnels.Tunnel` (`cloudflare/tunnels/Tunnel`) outputs `TunnelId`:

| Parameter | Description |
| :--- | :--- |
| `TunnelName` | Required name, unique in the account |
| `TunnelSecret` | Required secret of at least 32 bytes, in base64. It isn't saved in state |
| `ConfigSrc` | Immutable. Where the tunnel's configuration is kept. `"local"` keeps it with `cloudflared`, and `"cloudflare"` keeps it in the Cloudflare dashboard. Defaults to `"local"` |

`tunnels.TunnelVirtualNetwork` (`cloudflare/tunnels/TunnelVirtualNetwork`) outputs `VirtualNetworkId`:

| Parameter | Description |
| :--- | :--- |
| `VirtualNetworkName` | Required name of at most 256 characters, unique in the account |
| `Comment` | Required remark of at most 256 characters. Can be empty |
| `IsDefaultNetwork` | Whether the network is the default of the account. Defaults to `false` |

`tunnels.TunnelRoute` (`cloudflare/tunnels/TunnelRoute`) outputs `RouteId`:

| Parameter | Description |
| :--- | :--- |
| `Network` | Required IPv4 or IPv6 range, such as `"10.0.0.0/16"` |
| `TunnelId` | Required ID of the tunnel |
| `VirtualNetworkId` | Required ID of the virtual network |
| `Comment` | Remark of at most 100 characters. Defaults to `""` |

`tunnels.TunnelHostnameRoute` (`cloudflare/tunnels/TunnelHostnameRoute`) outputs `HostnameRouteId`:

| Parameter | Description |
| :--- | :--- |
| `Hostname` | Required hostname of at most 255 characters |
| `TunnelId` | Required ID of the tunnel |
| `MatchType` | `"exact"` for the hostname alone, or `"suffix"` for its subdomains too. Defaults to `"suffix"` |
| `Comment` | Remark. Defaults to `""` |

Cloudflare allows 1,000 tunnels, 1,000 virtual networks, and 50,000 routes of both kinds together for an account.
