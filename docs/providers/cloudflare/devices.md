# Devices

The Cloudflare One Client, which was called WARP, connects laptops and phones to your organization's private network. These resources set how the client works, which version of the client a device runs, which private address it gets, and what Cloudflare checks about it.

> **These resources are Untested.** They only follow Cloudflare's documentation. Try them with a few test devices first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`DevicesProfile`](#device-profile) | The settings of the client on some devices | **Untested** |
| [`DevicesPostureRule`](#posture-rule) | A check of a device, such as whether its disk is encrypted | **Untested** |
| [`DevicesManagedNetwork`](#managed-network) | How a device recognizes the office network | **Untested** |
| [`DevicesWarpSubnet`](#subnet) | A range of private addresses for devices | **Untested** |
| [`DevicesIpProfile`](#ip-profile) | Which devices get an address from a subnet | **Untested** |
| [`DevicesDeploymentGroup`](#deployment-group) | Which version of the client devices run | **Untested** |
| [`DevicesTunnelHostname`](#tunnel-hostname) | A hostname for a single device | **Untested** |

Notation doesn't manage the connections to other posture services. Create them in the Cloudflare dashboard and copy their IDs into your code.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` (see [Cloudflare Overview](./overview.md)) with these permissions on the account:

| Permission | Needed for |
| :--- | :--- |
| **Zero Trust Write** | Every resource except subnets |
| **Cloudflare One Networks Write** | Subnets |

Cloudflare doesn't document the permission to create, change or delete a tunnel hostname. Start with Zero Trust Write, which can read one.

## Device profile

A device profile sets how the client works on the devices that match an expression. Declare one with `devices.DevicesProfile` from `@notation/cloudflare/resources`:

```ts [infra/devices.ts]
import { deployment } from "@notation/core";
import { devices } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const supportDevices = new devices.DevicesProfile("profile:support", {
  config: {
    ProfileName: `${app}--${stage}--support`,
    Match: 'identity.email == "ada@example.com"',
    Precedence: 100,
    Enabled: true,
    SwitchLocked: true,
    AllowedToLeave: false,
  },
});
```

**A profile decides which traffic goes through Cloudflare**, so try it on one device first. Cloudflare uses the first profile that matches, starting with the lowest `Precedence`. A change can take 10 minutes to reach a device.

Deploy changes the settings in place. It sets a setting that your code leaves out to Cloudflare's default, also when someone changed it in the dashboard. These settings are different:

- **Split Tunnels:** Set `Exclude` or `Include`, but not both. Without them, a new profile gets Cloudflare's default routes. Deploy refuses to remove either of them, because a change of the mode resets the routes.
- **`FallbackDomains`** works only on the first deploy. Cloudflare's update can't change it, so deploy refuses a change, and doesn't notice one made elsewhere. Cloudflare's guide sets these domains only after the create, so check them in the dashboard after the first deploy.
- **`ServiceModeV2`**, **`GlobalAcceleration`**, **`VirtualNetworks`** and **`Default`** can be changed but not removed. Leave them out to keep what Cloudflare has.

> **`Default: true` changes the whole account.** It makes a profile of the type `"browser_extension"` the default. A `"warp"` profile can't have it.

When you delete a profile, its devices use the next profile that matches, or the default one. Deploy asks you to approve the delete.

## Posture rule

A posture rule checks something about a device. Access and Gateway policies can then require that the device passes. Declare one with `devices.DevicesPostureRule`:

```ts [infra/devices.ts]
export const encryptedDisk = new devices.DevicesPostureRule("posture:disk", {
  config: {
    PostureRuleName: `${app}--${stage}--encrypted-disk`,
    Type: "disk_encryption",
    Match: [{ platform: "mac" }],
    Input: { requireAll: true },
    Schedule: "5m",
    Expiration: "15m",
  },
});
```

`Input` depends on `Type`, and Notation doesn't check that they fit. Look at the posture results in the dashboard before you use the rule in a policy.

Deploy changes a rule in place, and clears an optional parameter that you remove. If each deploy plans to update the same rule, Cloudflare stores `Input` in another form than you wrote it. Write it in your code as Cloudflare returns it.

**An update can undo a limit that someone set in the dashboard.** Each update sends all the settings in your code, so it replaces a stricter `Input` that someone set. If you also changed the code of the resource, plan doesn't show this. If someone added an optional setting that your code doesn't have, such as `Expiration`, an update keeps it. But if a deploy that adds the same setting fails, and you then remove it from your code, the next deploy also removes the setting that someone else added. See [Changes that an update can undo](../../core/reconciliation.md#changes-that-an-update-can-undo).

A delete loses the rule's ID, which your policies use. Remove the rule from them first. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete.

## Managed network

A device recognizes your office when it can reach a server there that has a known TLS certificate. A device profile can then apply only in the office:

```ts [infra/devices.ts]
export const office = new devices.DevicesManagedNetwork("network:leeds", {
  config: {
    ManagedNetworkName: `${app}--${stage}--leeds`,
    Type: "tls",
    Config: {
      tls_sockaddr: "10.0.0.20:443",
      sha256: "<SHA-256 fingerprint of the certificate>",
    },
  },
});
```

Without `sha256`, the client verifies the certificate in the standard way. The name must be unique in the account. Device profiles refer to the network by its name, so change them too when you change it.

## Subnet

A subnet is the range from which devices get their private address:

```ts [infra/devices.ts]
export const laptops = new devices.DevicesWarpSubnet("subnet:laptops", {
  config: {
    WarpSubnetName: `${app}--${stage}--laptops`,
    Network: "10.90.0.0/16",
    Comment: "Laptops of the support team",
    IsDefaultNetwork: false,
  },
});
```

`Network` must be an IPv4 range of `/24` or larger inside `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` or `100.64.0.0/10`. Choose one that doesn't overlap the routes of your network.

> **`IsDefaultNetwork: true` changes a setting of the whole account.** An account has one default subnet. Cloudflare doesn't document what happens to the previous default, or whether you can set the value back to `false`. Keep it `false` unless this deployment manages the devices of the whole account.

Deploy refuses a new `Network`, and doesn't notice if the live range differs from your code. To move devices to another range, declare a second subnet and change the IP profile.

A delete loses the subnet's ID, so it needs your approval. Cloudflare refuses to delete a subnet that an IP profile uses.

## IP profile

An IP profile gives the devices that match an expression an address from a subnet:

```ts [infra/devices.ts]
export const supportAddresses = new devices.DevicesIpProfile("ips:support", {
  config: {
    IpProfileName: `${app}--${stage}--support`,
    Description: "Support team",
    Match: 'identity.email == "ada@example.com"',
    Precedence: 100,
    SubnetId: laptops.outputRef("WarpSubnetId"), // ← the subnet's ID
    Enabled: true,
  },
});
```

Cloudflare tries the profile with the lowest `Precedence` first. **A change affects only devices that register later.** A device that is already registered keeps its address until it registers again.

## Deployment group

A deployment group sets the version of the client for the devices of some device profiles:

```ts [infra/devices.ts]
export const pilot = new devices.DevicesDeploymentGroup("versions:pilot", {
  config: {
    DeploymentGroupName: `${app}--${stage}--pilot`,
    PolicyIds: [supportDevices.outputRef("PolicyId")],
    VersionConfig: [
      { target_environment: "windows", version: "<client version>" },
      { target_environment: "macos", version: "<client version>" },
    ],
  },
});
```

Deploy installs software on your users' devices through this resource. It works for Windows and macOS with version 2026.6.0 or later of the client, and can take 15 minutes to reach a device. A device profile can be in only one group. `PolicyIds` and `VersionConfig` are whole lists, so deploy removes an entry that someone added in the dashboard.

When you delete a group, its devices keep their version but no longer get new ones from the group. Cloudflare's API for deployment groups is in beta.

## Tunnel hostname

A tunnel hostname is a name for a single device that runs the client:

```ts [infra/devices.ts]
export const buildServer = new devices.DevicesTunnelHostname("host:build", {
  config: {
    TunnelId: "<WARP device tunnel ID>",
    Hostname: "build-server",
    Canonical: true,
  },
});
```

`Hostname` is a single label in lowercase, without dots. Each device has one canonical hostname:

- **The first hostname of a device is always canonical**, so set `Canonical: true` for it.
- **`Canonical: true` on another hostname takes over** from the current one. Set it to `true` for only one hostname of a device, or each deploy changes it again.
- **Cloudflare refuses to change `Canonical` to `false`.** Set another hostname to `true` first.

`TunnelId` can't change, so deploy refuses a new value. Remove the hostname and deploy, then declare it for the other device.

It isn't known what Cloudflare returns for a hostname that someone deleted outside Notation. Deploy might not notice the delete.

## Resources that already exist

Deploy never looks for an existing resource to take over. If a deploy stops while it creates one, the next deploy creates it again and prints a warning. The account can then have two of them. Delete the one that Notation doesn't know about in the Cloudflare dashboard. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

Every class derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. None of these resources can move to another account, so deploy refuses a change to it. An immutable parameter can't change after the first deploy.

`devices.DevicesProfile` outputs `PolicyId`:

| Parameter | Description |
| :--- | :--- |
| `ProfileName` | Required name, at most 100 characters |
| `Match` | Required expression that selects the devices |
| `Precedence` | Required number. Cloudflare tries the lowest first |
| `Enabled` | Required. Whether the profile applies |
| `Description` | Description |
| `ProfileType` | `"warp"`, the default, or `"browser_extension"`. Immutable |
| `BrowserExtensionConfig` | `{ proxy_control, proxy_enabled }`. Required for `"browser_extension"`, and only for it |
| `Default` | Whether this is the default profile of the account. Only for `"browser_extension"` |
| `SwitchLocked` | Whether users can't turn off the client. Defaults to `false` |
| `AllowModeSwitch`, `AllowUpdates` | Whether users can change the mode, and get notices of new versions. Default to `false` |
| `AllowedToLeave` | Whether users can leave the organization. Defaults to `true` |
| `AutoConnect` | Seconds until the client connects again after a user turned it off. Defaults to `0` |
| `CaptivePortal` | Seconds that the client stays off for the login page of a network. Defaults to `180` |
| `Exclude`, `Include` | Routes that don't use the tunnel, or the only ones that do. Each has an `address` or a `host`, and an optional `description` |
| `ExcludeOfficeIps` | Whether Microsoft's addresses skip the tunnel. Defaults to `false` |
| `FallbackDomains` | Domains that other DNS servers resolve, each `{ suffix, dns_server?, description? }`. Immutable |
| `DisableAutoFallback` | Whether the client doesn't guess a DNS server for a fallback domain without one. Defaults to `false` |
| `DnsSearchSuffixes` | At most 25 entries `{ suffix, description? }`, in order |
| `LanAllowMinutes`, `LanAllowSubnetSize` | How long users can reach their local network, and the size of its subnet |
| `ServiceModeV2` | `{ mode?, port? }`. `port` is for the proxy mode |
| `TunnelProtocol` | Protocol of the tunnel. Defaults to `""` |
| `VirtualNetworks` | `{ allowed, default }`, with IDs of [virtual networks](./tunnels.md). `allowed` must have the `default` |
| `GlobalAcceleration` | Settings for China, which Cloudflare has to enable for your account |
| `SupportUrl` | Link of the feedback button. Defaults to `""` |
| `RegisterInterfaceIpWithDns` | Whether the client registers its address with your own DNS server. Defaults to `true` |
| `EnableDeviceCredentialAuthentication`, `EnableNetbt`, `SccmVpnBoundarySupport`, `UninstallProtection` | Settings for Microsoft Entra and Windows. Default to `false` |

`devices.DevicesPostureRule` outputs `PostureRuleId`:

| Parameter | Description |
| :--- | :--- |
| `PostureRuleName` | Required name |
| `Type` | Required kind of check, such as `"disk_encryption"`, `"firewall"`, `"os_version"` or `"file"` |
| `Input` | The values to check, which depend on `Type` |
| `Match` | List of platforms to check, each `{ platform }` |
| `Schedule` | How often the client checks, such as `"5m"`. Cloudflare uses five minutes by default |
| `Expiration` | How long a result is valid. Use at least twice the `Schedule`. Without it, a result is valid until the next one |
| `Description` | Description |

`devices.DevicesManagedNetwork` outputs `ManagedNetworkId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `ManagedNetworkName` | Name, unique in the account |
| `Type` | `"tls"` |
| `Config` | `{ tls_sockaddr, sha256? }`. The address has the form `host:port` |

`devices.DevicesWarpSubnet` outputs `WarpSubnetId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `WarpSubnetName` | Name |
| `Network` | Immutable range |
| `Comment` | Description. It can be `""` |
| `IsDefaultNetwork` | Whether this is the default subnet of the account |

`devices.DevicesIpProfile` outputs `IpProfileId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `IpProfileName` | Name |
| `Description` | Description |
| `Match` | Expression of at most 10,000 characters that selects devices |
| `Precedence` | Whole number. Lower comes first |
| `SubnetId` | ID of the subnet |
| `Enabled` | Whether the profile applies |

An account can have 30 IP profiles.

`devices.DevicesDeploymentGroup` outputs `DeploymentGroupId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `DeploymentGroupName` | Name of 1 to 255 characters |
| `PolicyIds` | List of device profile IDs |
| `VersionConfig` | List of `{ target_environment, version }`, with one entry for each platform |

`devices.DevicesTunnelHostname` outputs `TunnelHostnameId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `TunnelId` | Immutable ID of the WARP device tunnel |
| `Hostname` | Label of 1 to 63 characters (`[a-z0-9-]`, no leading or trailing hyphen) |
| `Canonical` | Whether this is the main hostname of the device |
