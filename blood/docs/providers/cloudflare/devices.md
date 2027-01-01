# Devices

The Cloudflare One Client, which was called WARP, connects laptops and phones to your organization's private network. These resources set which version of the client a device runs and which private address it gets.

> **These resources are Untested.** They only follow Cloudflare's documentation. Try them with a few test devices first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md) one of them. You can still change them in place or destroy them.

| Function | Manages | Status |
| :--- | :--- | :--- |
| [`devices_managed_network`](#managed-network) | How a device recognizes the office network | **Untested** |
| [`devices_warp_subnet`](#subnet) | A range of private addresses for devices | **Untested** |
| [`devices_ip_profile`](#ip-profile) | Which devices get an address from a subnet | **Untested** |
| [`devices_deployment_group`](#deployment-group) | Which version of the client devices run | **Untested** |
| [`devices_tunnel_hostname`](#tunnel-hostname) | A hostname for a single device | **Untested** |

Notation doesn't manage device profiles. Posture rules are available only in TypeScript.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Zero Trust Write** permission on the account (see [Cloudflare Overview](./overview.md)). Subnets need **Cloudflare One Networks Write** instead. Cloudflare doesn't document the permission to create, change or delete a tunnel hostname.

## Managed network

A device recognizes your office when it can reach a server there that has a known TLS certificate. A device profile can then apply only in the office. Call `notation.cloudflare.devices_managed_network` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/devices.blood]
pub fn declare_devices() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let _ = notation.cloudflare.devices_managed_network(
        id: "leeds",
        name: "$prefix--leeds",
        type: .Tls,
        config: .{
            tls_sockaddr: "10.0.0.20:443",
            sha256: .Some("<SHA-256 fingerprint of the certificate>"),
        },
    )
}
```

Without `sha256`, the client verifies the certificate in the standard way. The name must be unique in the account. Device profiles refer to the network by its name, so change them too when you change it.

## Subnet

A subnet is the range from which devices get their private address:

```blood [infra/devices.blood]
let laptops = notation.cloudflare.devices_warp_subnet(
    id: "laptops",
    name: "$prefix--laptops",
    network: "10.90.0.0/16",
    comment: "Laptops of the support team",
    is_default_network: false,
)
```

`network` must be an IPv4 range of `/24` or larger inside `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` or `100.64.0.0/10`. Choose one that doesn't overlap the routes of your network.

> **`is_default_network: true` changes a setting of the whole account.** An account has one default subnet. Cloudflare doesn't document what happens to the previous default, or whether you can set the value back to `false`.

Deploy refuses a new `network`, and doesn't notice if the live range differs from your code. A delete loses the subnet's ID, so it needs your approval. Cloudflare refuses to delete a subnet that an IP profile uses.

## IP profile

An IP profile gives the devices that match an expression an address from a subnet:

```blood [infra/devices.blood]
let _ = notation.cloudflare.devices_ip_profile(
    id: "support-addresses",
    name: "$prefix--support",
    description: "Support team",
    match_: "identity.email == \"ada@example.com\"",
    precedence: 100,
    subnet_id: .Output(laptops.warp_subnet_id()),
    enabled: true,
)
```

Cloudflare tries the profile with the lowest `precedence` first. **A change affects only devices that register later.** A device that is already registered keeps its address until it registers again.

## Deployment group

A deployment group sets the version of the client for the devices of some device profiles:

```blood [infra/devices.blood]
let _ = notation.cloudflare.devices_deployment_group(
    id: "pilot",
    name: "$prefix--pilot",
    policy_ids: [.Id("<device profile ID>")],
    version_config: [.{ target_environment: "windows", version: "<client version>" }],
)
```

Deploy installs software on your users' devices through this resource. It works for Windows and macOS with version 2026.6.0 or later of the client, and can take 15 minutes to reach a device. A device profile can be in only one group. Deploy removes an entry that someone added to either list in the dashboard.

When you delete a group, its devices no longer get new versions from it. Cloudflare's API for deployment groups is in beta.

## Tunnel hostname

A tunnel hostname is a name for a single device that runs the client:

```blood [infra/devices.blood]
let _ = notation.cloudflare.devices_tunnel_hostname(
    id: "build-server",
    tunnel_id: .Id("<WARP device tunnel ID>"),
    hostname: "build-server",
    canonical: true,
)
```

Each device has one canonical hostname, and its first hostname is always canonical. `canonical: true` on another hostname takes over from the current one, so set it for only one hostname of a device. Cloudflare refuses to change it to `false`. Set another hostname to `true` first.

Deploy refuses a new `tunnel_id`. It isn't known what Cloudflare returns for a hostname that someone deleted outside Notation, so deploy might not notice the delete.

## Interrupted deploys

When a deploy stops while it creates one of these resources, the next deploy creates it again and prints a warning. Delete the extra one in the Cloudflare dashboard. See [Recovery](../../core/recovery.md).

## Reference

Every function derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and deploy refuses to move the resources to another account. Each function also takes an `id`, the resource ID in state, of 1 to 64 bytes. Every option is required, except for `sha256`.

| Function | Declares | Output |
| :--- | :--- | :--- |
| `devices_managed_network` | `cloudflare/devices/DevicesManagedNetwork` | `managed_network_id()` |
| `devices_warp_subnet` | `cloudflare/devices/DevicesWarpSubnet` | `warp_subnet_id()` |
| `devices_ip_profile` | `cloudflare/devices/DevicesIpProfile` | `ip_profile_id()` |
| `devices_deployment_group` | `cloudflare/devices/DevicesDeploymentGroup` | `deployment_group_id()` |
| `devices_tunnel_hostname` | `cloudflare/devices/DevicesTunnelHostname` | `tunnel_hostname_id()` |

| Option | Description |
| :--- | :--- |
| `config` | Address of the TLS server as `host:port`, and the fingerprint of its certificate |
| `network` | Immutable range of the subnet |
| `comment` | Description of the subnet. It can be `""` |
| `match_` | Expression of at most 10,000 characters that selects devices |
| `precedence` | Whole number. Lower comes first |
| `subnet_id` | `notation.Reference` to the subnet |
| `policy_ids` | List with a `notation.Reference` to each device profile |
| `version_config` | One entry for each platform, with its `target_environment` and `version` |
| `tunnel_id` | Immutable `notation.Reference` to the WARP device tunnel |
| `hostname` | Label of 1 to 63 characters (`[a-z0-9-]`, no leading or trailing hyphen) |

An account can have 30 IP profiles.
