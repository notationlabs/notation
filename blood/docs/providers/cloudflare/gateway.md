# Gateway

Cloudflare Gateway filters the DNS queries and web traffic of your organization's devices. Notation manages the parts below. It has no resource for the Gateway policies themselves.

> **These resources are Untested.** They only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md) one of them. You can still change them in place or destroy them.

| Function | Manages | Status |
| :--- | :--- | :--- |
| [`gateway_traffic_profile`](#traffic-profile) | An expression that several policies use | **Untested** |
| [`gateway_proxy_endpoint`](#proxy-endpoint) | An address that browsers use as their proxy | **Untested** |
| [`gateway_pac_file`](#pac-file) | A file that tells browsers which proxy to use | **Untested** |

Deploying them requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Zero Trust Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Traffic profile

A traffic profile is a named expression. When you change it, every policy that uses the profile changes too. Call `notation.cloudflare.gateway_traffic_profile` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/gateway.blood]
pub fn declare_gateway() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let games = notation.cloudflare.gateway_traffic_profile(
        id: "games",
        name: "$prefix--games",
        expression: "any(dns.domains[*] == \"games.example.com\")",
    )
}
```

The name must be unique in the account, and capitals don't make a difference. Cloudflare refuses a new expression that would break a policy that uses the profile. It also refuses to delete a profile that a policy uses, so remove it from your policies first.

## Proxy endpoint

A proxy endpoint lets browsers send their traffic to Gateway without a client on the device. Only the source addresses in `ips` can use this one:

```blood [infra/gateway.blood]
let _ = notation.cloudflare.gateway_proxy_endpoint(
    id: "office-proxy",
    name: "$prefix--office",
    kind: .Ip,
    ips: ["203.0.113.0/24"],
)
```

Cloudflare gives the endpoint a subdomain, which you copy from the dashboard. Browsers connect to `<subdomain>.proxy.cloudflare-gateway.com`.

**Use only the kind `.Ip`, with at least one range.** An endpoint of the kind `.Identity` must have no `ips`, and Notation always sends them. Cloudflare also doesn't document what an empty list allows.

A delete loses the subdomain, so it needs your approval. A new endpoint gets another one.

## PAC file

A PAC file is a JavaScript file that a browser downloads to find out which proxy to use. Cloudflare hosts it for you.:

```blood [infra/gateway.blood]
let _ = notation.cloudflare.gateway_pac_file(
    id: "office-pac",
    name: "$prefix--office",
    description: "Sends the office's traffic through Gateway",
    slug: .Some("${notation.Infra.app()}-${notation.Infra.stage()}-office"),
    contents: "function FindProxyForURL(url, host) { return \"HTTPS <subdomain>.proxy.cloudflare-gateway.com:443\"; }",
)
```

The URL is `https://pac.cloudflare-gateway.com/<account ID>/<slug>`. Set `slug`, so that you know the URL and a new file can have the same one. Deploy refuses a new `slug`, and doesn't notice if the live one differs from your code.

Browsers can take some minutes to use new `contents`, or longer if they keep a copy. While the file is deleted, browsers can't download it, so a delete needs your approval.

## Interrupted deploys

When a deploy stops while it creates one of these resources, the next deploy creates it again and prints a warning. Delete the extra one in the Cloudflare dashboard. See [Recovery](../../core/recovery.md).

## Reference

Every function derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and deploy refuses to move the resources to another account. Each function also takes a required `id`, the resource ID in state, of 1 to 64 bytes.

`gateway_traffic_profile(options: GatewayTrafficProfileOptions) -> GatewayTrafficProfile` declares `cloudflare/gateway/GatewayTrafficProfile`. `traffic_profile_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `name` | Required name of 1 to 200 characters |
| `expression` | Required expression of at most 4,096 bytes. It can't use another profile |
| `description` | What the profile is for. Deploy clears it when you remove it |

`gateway_proxy_endpoint(options: GatewayProxyEndpointOptions) -> GatewayProxyEndpoint` declares `cloudflare/gateway/GatewayProxyEndpoint`. `proxy_endpoint_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `name` | Required name |
| `kind` | Required and immutable. `.Ip` |
| `ips` | Required list of ranges that can connect, at most 2,000. The shortest prefix is `/8` for IPv4 and `/32` for IPv6 |

`gateway_pac_file(options: GatewayPacFileOptions) -> GatewayPacFile` declares `cloudflare/gateway/GatewayPacFile`. `pac_file_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `name` | Required name |
| `description` | Required description |
| `contents` | Required JavaScript of at most 256 KB |
| `slug` | Immutable end of the URL. Cloudflare chooses one if you leave it out |
