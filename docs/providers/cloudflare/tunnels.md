# Tunnels

A Cloudflare tunnel connects a private server to Cloudflare. You run Cloudflare's program `cloudflared` next to the server. It opens a connection out to Cloudflare, so the server needs no public address and no open port. Notation manages the tunnel and the routes that send traffic into it. You run `cloudflared` yourself.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Cloudflare Tunnel Write** permission on the account (see [Cloudflare Overview](./overview.md)).

| Class | Manages |
| :--- | :--- |
| [`Tunnel`](#tunnel) | The tunnel that `cloudflared` connects to |
| [`TunnelConfiguration`](#public-hostnames) | The public hostnames that a tunnel serves |
| [`TunnelVirtualNetwork`](#virtual-network) | A separate space of private addresses |
| [`TunnelRoute`](#route) | The private address range that a tunnel serves |
| [`TunnelHostnameRoute`](#hostname-route) | The private hostname that a tunnel serves |
| [`TunnelWarpConnector`](#mesh-node) (**Untested**) | A Linux host that joins your network to Cloudflare Mesh |
| [`TunnelWarpConnectorHostname`](#mesh-hostname) (**Untested**) | A name for a Mesh node |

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

To publish a web application, point a [DNS record](./dns.md) of the same account at the tunnel:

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

`cloudflared` also has to know where the application runs. By default, it reads that from a configuration file on the server. To keep it in your code instead, create the tunnel with `ConfigSrc: "cloudflare"` and declare its [public hostnames](#public-hostnames).

Deploy changes the name and the secret in place. When you change the secret, give `cloudflared` the new one too. Cloudflare never returns the secret, so deploy can't notice a secret that someone changed outside Notation.

- **A new `ConfigSrc`** needs a new tunnel, so deploy refuses it. The new tunnel would have another `TunnelId`. Declare a second tunnel instead, move the routes and records to it, and then remove the first one. Deploy doesn't notice if the `ConfigSrc` of a live tunnel differs from your code.
- **A delete** loses the `TunnelId` and the secret's access to it, so deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve it. Stop `cloudflared` first. Cloudflare refuses to delete a tunnel that still has private routes, including routes that you made outside Notation.

## Public hostnames

A configuration tells `cloudflared` which service gets the requests for each public hostname. A tunnel has only one configuration, so `tunnels.TunnelConfiguration` has all of its hostnames. The tunnel needs `ConfigSrc: "cloudflare"`, which you can only choose when you create it:

```ts [infra/web.ts]
import { deployment } from "@notation/core";
import { tunnels } from "@notation/cloudflare/resources";
import { sources } from "@notation/std/resources";

const { app, stage } = deployment();

const webSecret = new sources.Env("web-tunnel-secret", {
  config: { key: "WEB_TUNNEL_SECRET" },
});

export const webTunnel = new tunnels.Tunnel("tunnel:web", {
  config: {
    TunnelName: `${app}--${stage}--web`,
    TunnelSecret: webSecret.credentials.value,
    ConfigSrc: "cloudflare", // ← required for a TunnelConfiguration
  },
});

export const webHostnames = new tunnels.TunnelConfiguration("hostnames:web", {
  config: {
    TunnelId: webTunnel.outputRef("TunnelId"),
    Ingress: [
      { hostname: "wiki.example.com", service: "http://localhost:8000" },
      {
        hostname: "shop.example.com",
        path: "^/api/",
        service: "https://localhost:8443",
        originRequest: { originServerName: "shop.internal" },
      },
      { service: "http_status:404" }, // ← answers everything else
    ],
  },
});
```

The first rule that matches a request applies. The last rule must have no `hostname` and no `path`, so that it matches every request. The configuration doesn't make DNS records, so give each hostname a [record](#tunnel) that points at the tunnel.

`originRequest` sets how `cloudflared` connects to one service. `OriginRequest`, next to `Ingress`, does the same for all of them.

**Deploy replaces the whole configuration when you change it.** It removes the hostnames that someone added in the dashboard, so keep all of them in your code. It keeps the `OriginRequest` that someone set outside deploy, if your code has none. If your code has `OriginRequest`, or an `originRequest` in a rule, deploy removes each setting that it leaves out, such as `access`.

- **A tunnel that already has a configuration** isn't taken over, and the create fails. Move its hostnames to your code and reset it with [Cloudflare's API](https://developers.cloudflare.com/api/), with the request in the error. The tunnel serves no hostname until the next deploy. Don't change the configuration in the dashboard during the first deploy, which could replace that change.
- **A tunnel with a local configuration** is refused too, because Cloudflare would change it to `"cloudflare"` for good, and `cloudflared` would no longer use its file.
- **When you remove the configuration from your code**, deploy makes it empty, and the tunnel serves none of its hostnames. The tunnel stays. The same happens to the old tunnel if you change `TunnelId`, after deploy configured the new one.
- **A password in the URL of a `service`** is refused, because Notation would save it in the state. Keep the password in the service, or use a service that needs none. If someone sets one in the dashboard, deploy removes it and doesn't save it.
- **WARP routing** isn't managed. Deploy doesn't show the setting, and a change of the configuration could turn it off.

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

## Mesh node

Cloudflare Mesh connects private networks through a Linux host that runs the Cloudflare One Client. Cloudflare's documentation calls this host a Mesh node, and its API calls it a WARP Connector. Mesh is in beta.

> **`TunnelWarpConnector` and `TunnelWarpConnectorHostname` are Untested.** They only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

```ts [infra/office.ts]
export const officeNode = new tunnels.TunnelWarpConnector("node:office", {
  config: { WarpConnectorName: `${app}--${stage}--office-node` },
});
```

These resources need the **Cloudflare One Connectors Write** or **Cloudflare One Connector: WARP Write** permission on the account.

Deploy creates the node but doesn't connect a host to it. Copy the node's token from the Cloudflare dashboard and [register the host](https://developers.cloudflare.com/mesh/get-started/) with it. Anyone with the token can connect a host as this node, so keep it secret.

To send traffic for private addresses to the node, pass `officeNode.outputRef("WarpConnectorId")` as the `TunnelId` of a [`TunnelRoute`](#route).

- **`Ha: true`** lets several hosts stand in for each other. You can only choose it when you create the node, so deploy refuses a change. Deploy can't notice if it differs from your code.
- **The secret of a node** isn't managed by Notation. If you set one outside Notation, check that it still works after you rename the node, because Cloudflare doesn't document that a rename keeps it.
- **A delete** loses the node's ID and token, so deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve it. Remove the client from the host yourself.

## Mesh hostname

A Mesh hostname gives a node a name of a single label:

```ts [infra/office.ts]
export const officeNodeName = new tunnels.TunnelWarpConnectorHostname(
  "node-name:office",
  {
    config: {
      TunnelId: officeNode.outputRef("WarpConnectorId"),
      Hostname: "office",
    },
  },
);
```

Write `Hostname` in lowercase, because Cloudflare saves it that way.

Every node with hostnames has a single canonical hostname, which is the first one by default. To choose another one, set `Canonical: true` on it. **Don't set `Canonical: false`**, because Cloudflare refuses to take the status away. Don't set `true` on two hostnames of the same node either, because each deploy then moves the status between them. When you remove `Canonical` from your code, the hostname keeps the status until another one takes it.

## Resources that already exist

Deploy never takes over an existing tunnel, virtual network or route. The create fails if the account already has a tunnel or virtual network with the name, a route for the range in the virtual network, or a route for the hostname.

The same error appears when an earlier deploy stopped while it created the resource. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

Deploy doesn't take over an existing Mesh node or hostname either, but the create might not fail, because Cloudflare doesn't document whether it refuses a second one with the same name. If a deploy stopped while it created one, check the Cloudflare dashboard for a duplicate after the next deploy.

If someone deletes one of these resources outside Notation, the next deploy creates a new one with a new ID. A `TunnelConfiguration` has no ID of its own, so deploy writes it again. Your credentials file then needs the new `TunnelId`.

## Reference

Every class derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. None of these resources can move to another account, so deploy refuses a change to it.

`tunnels.Tunnel` (`cloudflare/tunnels/Tunnel`) outputs `TunnelId`:

| Parameter | Description |
| :--- | :--- |
| `TunnelName` | Required name, unique in the account |
| `TunnelSecret` | Required secret of at least 32 bytes, in base64. It isn't saved in state |
| `ConfigSrc` | Immutable. Where the tunnel's configuration is kept. `"local"` keeps it with `cloudflared`. `"cloudflare"` keeps it at Cloudflare, where a `TunnelConfiguration` or the dashboard sets it. Defaults to `"local"` |

`tunnels.TunnelConfiguration` (`cloudflare/tunnels/TunnelConfiguration`) has no outputs. Cloudflare allows 1 MB for a configuration:

| Parameter | Description |
| :--- | :--- |
| `TunnelId` | Required, immutable ID of a tunnel with `ConfigSrc: "cloudflare"` |
| `Ingress` | Required list of rules |
| `OriginRequest` | How `cloudflared` connects to the services of all rules |

A rule of `Ingress` has these members:

| Member | Description |
| :--- | :--- |
| `service` | Required. An address such as `"http://localhost:8000"` or `"ssh://localhost:22"`, or `"http_status:404"` for a fixed answer |
| `hostname` | Public hostname in lowercase, or a wildcard such as `"*.example.com"`. Write other letters than a to z in Punycode |
| `path` | Regular expression that the path must match |
| `originRequest` | Settings for this rule, which override those in `OriginRequest` |

`OriginRequest` and `originRequest` have these optional members. Times are in seconds:

| Member | Description |
| :--- | :--- |
| `access` | Lets in only requests with a valid token from [Cloudflare Access](./access.md). Needs `audTag` and `teamName`, and accepts `required` |
| `originServerName`, `matchSNItoHost`, `caPool`, `noTLSVerify` | How `cloudflared` checks the certificate of the service |
| `httpHostHeader` | The `Host` header that the service receives |
| `http2Origin`, `disableChunkedEncoding`, `proxyType` | The protocol between `cloudflared` and the service |
| `connectTimeout`, `tlsTimeout`, `tcpKeepAlive`, `noHappyEyeballs` | How `cloudflared` opens a connection |
| `keepAliveConnections`, `keepAliveTimeout` | How many idle connections it keeps, and for how long |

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

`tunnels.TunnelWarpConnector` (`cloudflare/tunnels/TunnelWarpConnector`) outputs `WarpConnectorId`:

| Parameter | Description |
| :--- | :--- |
| `WarpConnectorName` | Required name |
| `Ha` | Immutable. Whether several hosts can back each other up. Defaults to `false` |

`tunnels.TunnelWarpConnectorHostname` (`cloudflare/tunnels/TunnelWarpConnectorHostname`) outputs `WarpConnectorHostnameId`:

| Parameter | Description |
| :--- | :--- |
| `TunnelId` | Required, immutable ID of the Mesh node |
| `Hostname` | Required label of 1 to 63 lowercase letters, digits and inner hyphens |
| `Canonical` | `true` makes this the canonical hostname of the node. Leave it out otherwise |

Cloudflare allows 50 Mesh nodes, 1,000 tunnels, 1,000 virtual networks, and 50,000 routes of both kinds together for an account.
