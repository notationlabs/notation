# Tunnels

A Cloudflare tunnel connects a private server to Cloudflare. You run Cloudflare's program `cloudflared` next to the server. It opens a connection out to Cloudflare, so the server needs no public address and no open port. Notation manages the tunnel and the routes that send traffic into it. You run `cloudflared` yourself.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Cloudflare Tunnel Write** permission on the account (see [Cloudflare Overview](./overview.md)).

| Function | Manages |
| :--- | :--- |
| [`tunnel`](#tunnel) | The tunnel that `cloudflared` connects to |
| [`tunnel_virtual_network`](#virtual-network) | A separate space of private addresses |
| [`tunnel_route`](#route) | The private address range that a tunnel serves |
| [`tunnel_hostname_route`](#hostname-route) | The private hostname that a tunnel serves |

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

## Resources that already exist

Deploy never takes over an existing tunnel, virtual network or route. The create fails if the account already has a tunnel or virtual network with the name, a route for the range in the virtual network, or a route for the hostname.

The same error appears when an earlier deploy stopped while it created the resource. See [Recovery](../../core/recovery.md).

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

Cloudflare allows 1,000 tunnels, 1,000 virtual networks, and 50,000 routes of both kinds together for an account.
