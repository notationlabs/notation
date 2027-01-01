# Tunnels

A Cloudflare tunnel connects a private server to Cloudflare. You run Cloudflare's program `cloudflared` next to the server. It opens a connection out to Cloudflare, so the server needs no public address and no open port. Notation manages the tunnel and the routes that send traffic into it. You run `cloudflared` yourself.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Cloudflare Tunnel Write** permission on the account (see [Cloudflare Overview](./overview.md)).

| Function | Manages |
| :--- | :--- |
| [`tunnel`](#tunnel) | The tunnel that `cloudflared` connects to |
| [`tunnel_virtual_network`](#virtual-network) | A separate space of private addresses |
| [`tunnel_route`](#route) | The private address range that a tunnel serves |
| [`tunnel_hostname_route`](#hostname-route) | The private hostname that a tunnel serves |
| [`tunnel_warp_connector`](#mesh-node) (**Untested**) | A Linux host that joins your network to Cloudflare Mesh |
| [`tunnel_warp_connector_hostname`](#mesh-hostname) (**Untested**) | A name for a Mesh node |

## Tunnel

`cloudflared` proves that it may serve a tunnel with the tunnel's secret. Choose the secret yourself. This command makes one:

```sh [Terminal]
openssl rand -base64 32
```

Set the environment variable `OFFICE_TUNNEL_SECRET` to the secret where you run deploy, and call `notation.cloudflare.tunnel` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/office.blood]
pub fn declare_office() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let secret = notation.env(id: "office-tunnel-secret", key: "OFFICE_TUNNEL_SECRET")
    let office = notation.cloudflare.tunnel(
        id: "office",
        name: "$prefix--office",
        tunnel_secret: secret,
    )
}
```

`name` must be unique in the account. `office.tunnel_id()` is an [output](../../core/outputs-and-contributions.md) with the ID that Cloudflare gives the tunnel.

To connect the server, give `cloudflared` a credentials file with your account ID, the secret and the tunnel's ID:

```json [office.json]
{
  "AccountTag": "<account ID>",
  "TunnelSecret": "<secret>",
  "TunnelID": "<tunnel ID>"
}
```

```sh [Terminal]
cloudflared tunnel --credentials-file office.json run <tunnel ID>
```

To publish a web application, also point a proxied [DNS record](./dns.md) of the same account at `<tunnel ID>.cfargotunnel.com`, and set the application's address in the configuration of `cloudflared`. A Blood record can't build that name from the output, so deploy the tunnel first and copy its ID.

Deploy changes the name and the secret in place. When you change the secret, give `cloudflared` the new one too. Cloudflare never returns the secret, so deploy can't notice a secret that someone changed outside Notation.

- **A new `config_src`** needs a new tunnel, so deploy refuses it. The new tunnel would have another ID. Declare a second tunnel instead, move the routes and records to it, and then remove the first one. Deploy doesn't notice if the `config_src` of a live tunnel differs from your code.
- **A delete** loses the tunnel's ID and the secret's access to it, so deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve it. Stop `cloudflared` first. Cloudflare refuses to delete a tunnel that still has private routes, including routes that you made outside Notation.

## Virtual network

Two offices can both use the addresses `10.0.0.0/16`. A virtual network keeps them apart, because each virtual network has its own routes. This one is for the first office:

```blood [infra/office.blood]
let network = notation.cloudflare.tunnel_virtual_network(
    id: "office-network",
    name: "$prefix--office",
    comment: "Office in Leeds",
)
```

`name` must be unique in the account. `comment` is required, but it can be `""`.

> **`is_default_network: .Some(true)` changes a setting of the whole account.** The account has one default network, and this network takes the place of the current one. Notation doesn't put the old default back when you remove the option or the network. Set the default network in only one deployment.

Deploy changes a virtual network in place. A delete loses its ID, so it needs your approval. Cloudflare refuses to delete a virtual network that still has routes.

## Route

A route sends the traffic for a range of private addresses through a tunnel. This one serves the office's addresses:

```blood [infra/office.blood]
let _ = notation.cloudflare.tunnel_route(
    id: "office-route",
    network: "10.0.0.0/16",
    tunnel_id: .Output(office.tunnel_id()),
    virtual_network_id: .Output(network.virtual_network_id()),
)
```

`network` is an IPv4 or IPv6 range with its prefix length. Write the first address of the range, and write IPv6 in lowercase and in its shortest form. For example, write `10.0.0.0/16`, not `10.0.0.7/16`. If Cloudflare saves the range in another form, every deploy tries to change it back.

For a tunnel or network from elsewhere, pass its ID, such as `.Id("f70ff985-a4ef-4643-bbbc-4a0ed4fc8415")`. `virtual_network_id` is required. To use the account's default network, copy its ID from the Cloudflare dashboard.

Deploy changes a route in place. When you remove the route, clients can no longer reach the addresses through the tunnel.

## Hostname route

A hostname route sends the traffic for a private hostname through a tunnel, so you don't need to know the server's address:

```blood [infra/office.blood]
let _ = notation.cloudflare.tunnel_hostname_route(
    id: "payroll-route",
    hostname: "payroll.internal",
    match_type: .Some(.Exact), // ← without it, the route also serves subdomains
    tunnel_id: .Output(office.tunnel_id()),
)
```

Write `hostname` in lowercase, without a wildcard or a dot at either end. An IP address isn't allowed. When several routes match a hostname, Cloudflare uses the exact one first, and then the one with the longest matching suffix.

An account can have one route for each hostname, whatever its `match_type`. Deploy changes the route in place.

## Mesh node

Cloudflare Mesh connects private networks through a Linux host that runs the Cloudflare One Client. Cloudflare's documentation calls this host a Mesh node, and its API calls it a WARP Connector. Mesh is in beta.

> **`tunnel_warp_connector` and `tunnel_warp_connector_hostname` are Untested.** They only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them. You can still destroy them.

```blood [infra/office.blood]
let node = notation.cloudflare.tunnel_warp_connector(
    id: "office-node",
    name: "$prefix--office-node",
)
```

These resources need the **Cloudflare One Connectors Write** or **Cloudflare One Connector: WARP Write** permission on the account.

Deploy creates the node but doesn't connect a host to it. Copy the node's token from the Cloudflare dashboard and [register the host](https://developers.cloudflare.com/mesh/get-started/) with it. Anyone with the token can connect a host as this node, so keep it secret.

To send traffic for private addresses to the node, pass `.Output(node.warp_connector_id())` as the `tunnel_id` of a [`tunnel_route`](#route).

- **`ha: .Some(true)`** lets several hosts stand in for each other. You can only choose it when you create the node, so deploy refuses a change. Deploy can't notice if it differs from your code.
- **The secret of a node** isn't managed by Notation. If you set one outside Notation, check that it still works after you rename the node, because Cloudflare doesn't document that a rename keeps it.
- **A delete** loses the node's ID and token, so deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve it. Remove the client from the host yourself.

## Mesh hostname

A Mesh hostname gives a node a name of a single label:

```blood [infra/office.blood]
let _ = notation.cloudflare.tunnel_warp_connector_hostname(
    id: "office-node-name",
    tunnel_id: .Output(node.warp_connector_id()),
    hostname: "office",
)
```

Write `hostname` in lowercase, because Cloudflare saves it that way.

Every node with hostnames has a single canonical hostname, which is the first one by default. To choose another one, set `canonical: .Some(true)` on it. **Don't use `.Some(false)`**, because Cloudflare refuses to take the status away. Don't use `.Some(true)` on two hostnames of the same node either, because each deploy then moves the status between them. When you remove `canonical` from your code, the hostname keeps the status until another one takes it.

## Resources that already exist

Deploy never takes over an existing tunnel, virtual network or route. The create fails if the account already has a tunnel or virtual network with the name, a route for the range in the virtual network, or a route for the hostname.

The same error appears when an earlier deploy stopped while it created the resource. See [Recovery](../../core/recovery.md).

Deploy doesn't take over an existing Mesh node or hostname either, but the create might not fail, because Cloudflare doesn't document whether it refuses a second one with the same name. If a deploy stopped while it created one, check the Cloudflare dashboard for a duplicate after the next deploy.

If someone deletes one of these resources outside Notation, the next deploy creates a new one with a new ID. Your credentials file then needs the new tunnel ID.

## Reference

Every function derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. None of these resources can move to another account, so deploy refuses a change to it. Each function also takes a required `id`, the resource ID in state, of 1 to 64 bytes.

`tunnel(options: TunnelOptions) -> Tunnel` declares `cloudflare/tunnels/Tunnel`. `tunnel_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `name` | Required name, unique in the account |
| `tunnel_secret` | Required `notation.Credential` of at least 32 bytes, in base64. It isn't saved in state |
| `config_src` | Immutable. Where the tunnel's configuration is kept. `.Local` keeps it with `cloudflared`, and `.Cloudflare` keeps it in the Cloudflare dashboard. Defaults to `.Local` |

`tunnel_virtual_network(options: TunnelVirtualNetworkOptions) -> TunnelVirtualNetwork` declares `cloudflare/tunnels/TunnelVirtualNetwork`. `virtual_network_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `name` | Required name of at most 256 characters, unique in the account |
| `comment` | Required remark of at most 256 characters. Can be empty |
| `is_default_network` | Whether the network is the default of the account. Defaults to `false` |

`tunnel_route(options: TunnelRouteOptions) -> TunnelRoute` declares `cloudflare/tunnels/TunnelRoute`. `route_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `network` | Required IPv4 or IPv6 range, such as `"10.0.0.0/16"` |
| `tunnel_id` | Required `notation.Reference` to the tunnel |
| `virtual_network_id` | Required `notation.Reference` to the virtual network |
| `comment` | Remark of at most 100 characters. Defaults to `""` |

`tunnel_hostname_route(options: TunnelHostnameRouteOptions) -> TunnelHostnameRoute` declares `cloudflare/tunnels/TunnelHostnameRoute`. `hostname_route_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `hostname` | Required hostname of at most 255 characters |
| `tunnel_id` | Required `notation.Reference` to the tunnel |
| `match_type` | `.Exact` for the hostname alone, or `.Suffix` for its subdomains too. Defaults to `.Suffix` |
| `comment` | Remark of at most 256 characters. Defaults to `""` |

`tunnel_warp_connector(options: TunnelWarpConnectorOptions) -> TunnelWarpConnector` declares `cloudflare/tunnels/TunnelWarpConnector`. `warp_connector_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `name` | Required name |
| `ha` | Immutable. Whether several hosts can back each other up. Defaults to `false` |

`tunnel_warp_connector_hostname(options: TunnelWarpConnectorHostnameOptions) -> TunnelWarpConnectorHostname` declares `cloudflare/tunnels/TunnelWarpConnectorHostname`. `warp_connector_hostname_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `tunnel_id` | Required, immutable `notation.Reference` to the Mesh node |
| `hostname` | Required label of 1 to 63 lowercase letters, digits and inner hyphens |
| `canonical` | `.Some(true)` makes this the canonical hostname of the node. Leave it out otherwise |

Cloudflare allows 50 Mesh nodes, 1,000 tunnels, 1,000 virtual networks, and 50,000 routes of both kinds together for an account.
