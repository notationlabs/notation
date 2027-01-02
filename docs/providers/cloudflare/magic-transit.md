# Magic Transit

Cloudflare Magic Transit sends the traffic for your own IP addresses through Cloudflare, which stops attacks before they reach your network. The same API also manages Cloudflare's private networks between offices and data centers (Magic WAN). Both are paid products for enterprise accounts.

> **These resources are Untested.** Notation's test account doesn't have Magic Transit, so the resources only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`MagicTransitSite`](#site) | An office or data center with a Cloudflare connector | **Untested** |
| [`MagicTransitSiteAcl`](#site-acl) | Which local networks of a site can reach each other | **Untested** |
| [`MagicTransitSiteWan`](#site-wan) | An internet connection of a site | **Untested** |
| [`MagicTransitSiteLan`](#site-lan) | A local network of a site | **Untested** |
| [`MagicTransitSiteNetflowConfig`](#netflow) | Where a site sends its flow records | **Untested** |
| [`MagicTransitCf1Site`](#cloudflare-one-site) | A location that groups its network connections | **Untested** |
| [`MagicTransitCf1SiteRamp`](#ramp) | The link between a Cloudflare One site and a tunnel | **Untested** |
| [`MagicTransitGreTunnel`](#gre-tunnel) | A GRE tunnel between your network and Cloudflare | **Untested** |
| [`MagicTransitRoute`](#route) | Where Cloudflare sends the traffic for a prefix | **Untested** |
| [`MagicTransitRedundancyGroup`](#redundancy-group) | Tunnels that back each other up | **Untested** |
| [`MagicTransitEndpointHealthCheck`](#endpoint-health-check) | A probe of an address in your network | **Untested** |
| [`MagicTransitBgpFilterProfile`](#bgp-filter-profile) | Which routes Cloudflare accepts or advertises over BGP | **Untested** |
| [`MagicTransitDnsProtectionRule`](#dns-protection-rule) | Protection against DNS floods | **Untested** |
| [`MagicTransitSynProtectionRule`](#tcp-protection-rules) | Protection against SYN floods | **Untested** |
| [`MagicTransitTcpFlowProtectionRule`](#tcp-protection-rules) | Protection against TCP packets that belong to no connection | **Untested** |
| [`MagicTransitSynProtectionFilter`](#tcp-protection-filters) | An exception to the SYN flood rules | **Untested** |
| [`MagicTransitTcpFlowProtectionFilter`](#tcp-protection-filters) | An exception to the TCP flow rules | **Untested** |
| [`MagicTransitTcpProtectionPrefix`](#protected-prefix) | Which of your prefixes have Advanced DDoS Protection | **Untested** |
| [`MagicTransitTcpProtectionAllowlistPrefix`](#allowlist-prefix) | A source that skips TCP protection | **Untested** |

Notation doesn't manage connectors, IPsec tunnels, or the custom apps of Cloudflare WAN. Create them in the Cloudflare dashboard and copy their IDs into your code. Turning on Advanced TCP Protection is also up to you.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` (see [Cloudflare Overview](./overview.md)) with these permissions on the account:

| Permission | Needed for |
| :--- | :--- |
| **Magic WAN Write** or **Magic Transit Write** | Sites, WANs, LANs, ACLs, NetFlow, GRE tunnels, routes, Cloudflare One sites, ramps and BGP filter profiles |
| **Magic Transit Write** | Endpoint health checks |
| **DDoS Protection Write** | Protection rules, filters, protected prefixes and the allowlist |

Cloudflare doesn't document the permission for redundancy groups, or for creating a ramp or a NetFlow configuration. Start with Magic Transit Write.

## Site

A site is a place where you run a Cloudflare connector, which is an appliance that links the local network to Cloudflare. Declare one with `magicTransit.MagicTransitSite` from `@notation/cloudflare/resources`:

```ts [infra/network.ts]
import { deployment } from "@notation/core";
import { magicTransit } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const leeds = new magicTransit.MagicTransitSite("site:leeds", {
  config: {
    SiteName: `${app}--${stage}--leeds`,
    ConnectorId: "<connector ID>",
    Location: { lat: "53.8008", lon: "-1.5491" },
  },
});
```

For a site with two connectors, set `HaMode: true` and `SecondaryConnectorId` too.

**You can't remove an optional parameter once it is deployed.** Cloudflare doesn't document how to clear one, so plan and deploy refuse the change instead of leaving the old value in place without telling you. Set another value instead. Deploy also doesn't notice a value that someone sets outside Notation for a parameter that isn't in your code.

> **Deleting a site can delete its LANs, WANs, ACLs and other settings**, including the ones that you made in the dashboard. Cloudflare doesn't document what happens to them. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete.

## Site WAN

A WAN is a port of the connector that leads to the internet:

```ts [infra/network.ts]
export const leedsFibre = new magicTransit.MagicTransitSiteWan("wan:leeds", {
  config: {
    SiteId: leeds.outputRef("SiteId"),
    WanName: "Fibre",
    Physport: 1,
    Priority: 1,
    StaticAddressing: {
      address: "198.51.100.2/30",
      gateway_address: "198.51.100.1",
    },
  },
});
```

Without `StaticAddressing`, the connector asks for its address with DHCP. Cloudflare uses `ProvisionedUploadKbps` to give some traffic priority.

## Site LAN

A LAN is a port of the connector that leads to a local network. This one also gives the devices their addresses:

```ts [infra/network.ts]
export const leedsTills = new magicTransit.MagicTransitSiteLan("lan:tills", {
  config: {
    SiteId: leeds.outputRef("SiteId"),
    LanName: "Tills",
    Physport: 2,
    VlanTag: 42,
    StaticAddressing: {
      address: "10.0.42.1/24",
      dhcp_server: {
        dhcp_pool_start: "10.0.42.100",
        dhcp_pool_end: "10.0.42.200",
        dns_server: "10.0.0.53",
      },
    },
  },
});
```

On a site with two connectors, `StaticAddressing` is required, with `secondary_address` and `virtual_address`. Deploy saves the values of `dhcp_options` in state, so don't put a secret in them.

**A mistake in a WAN or a LAN can cut the site off.** These rules apply to both:

- An update sends every parameter in your code. Cloudflare doesn't say what happens to a setting that your code leaves out, so write each one that you care about. This also applies to the members of `StaticAddressing`.
- Plan and deploy refuse to remove an optional parameter, because Cloudflare doesn't document how to clear one. To go back to DHCP, remove the WAN or LAN and deploy, then declare it again. The port doesn't work in between.
- Removing one from your code disconnects that port at the next deploy, without asking for approval.

## Site ACL

LANs of a site can't always reach each other. An ACL allows traffic between two of them. This ACL lets the tills reach the stock server on port 443:

```ts [infra/network.ts]
export const tillsToStock = new magicTransit.MagicTransitSiteAcl(
  "acl:tills-to-stock",
  {
    config: {
      SiteId: leeds.outputRef("SiteId"),
      SiteAclName: "Tills to stock server",
      Lan1: { lan_id: leedsTills.outputRef("SiteLanId") },
      Lan2: { lan_id: "<LAN ID of the server>", ports: [443] },
      Protocols: ["tcp"],
      ForwardLocally: true, // ← keeps the traffic inside the site
    },
  },
);
```

**An ACL without `ports` and `port_ranges` allows every port of the LAN**, and an ACL without `subnets` allows every subnet. Plan and deploy therefore refuse to remove `ports`, `port_ranges`, `subnets` or an optional parameter from a deployed ACL, because Cloudflare doesn't document how to clear them. They also refuse an empty list. To drop a restriction, remove the ACL from your code and deploy, then declare a new one.

Deploy doesn't compare a list that your code leaves out, so it doesn't notice one that someone adds outside Notation.

## NetFlow

A NetFlow configuration makes a site send a record of its network flows to a collector, such as your monitoring server:

```ts [infra/network.ts]
export const leedsFlows = new magicTransit.MagicTransitSiteNetflowConfig(
  "netflow:leeds",
  {
    config: {
      SiteId: leeds.outputRef("SiteId"),
      CollectorIp: "10.0.0.20",
      CollectorPort: 2055,
      SamplingRate: 100, // one packet in 100
      ActiveTimeout: 60, // seconds
      InactiveTimeout: 15, // seconds
    },
  },
);
```

A site has a single NetFlow configuration. Deploy refuses to take over one that already exists. If a deploy stops while it creates the configuration, the next one can't tell who made it and refuses too. Check the configuration in Cloudflare, and delete it there only if it is yours.

## Cloudflare One site

A Cloudflare One site groups the connections of a location, so that you can see them together in the dashboard. It isn't the same as a `MagicTransitSite`, which describes a place with a Cloudflare connector:

```ts [infra/network.ts]
export const leedsOffice = new magicTransit.MagicTransitCf1Site("cf1-site:leeds", {
  config: {
    Cf1SiteName: `${app}--${stage}--leeds`,
    Description: "Leeds office",
    Location: { lat: 53.8008, long: -1.5491, name: "Leeds" },
  },
});
```

`Cf1SiteName` must be unique in the account. `Description` and `Location` are required, because Cloudflare doesn't document how to clear them. Set all three members of `Location`. If Cloudflare returns a member that your code leaves out, every deploy tries to change the site.

> **Deleting a site can delete its ramps**, including the ones that you added in the dashboard. Cloudflare doesn't document what happens to them. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete.

## Ramp

A ramp adds an existing tunnel, interconnect or connector to a Cloudflare One site:

```ts [infra/network.ts]
export const leedsRamp = new magicTransit.MagicTransitCf1SiteRamp("ramp:leeds", {
  config: {
    Cf1SiteId: leedsOffice.outputRef("Cf1SiteId"),
    RampType: "gre",
    SourceRampId: "<GRE tunnel ID>", // or the GreTunnelId of a MagicTransitGreTunnel
  },
});
```

`Cf1SiteId` is the ID of a Cloudflare One site, and not the `SiteId` of a `MagicTransitSite`.

Cloudflare can't change a ramp, so deploy refuses every change to one. Remove the ramp and deploy, then declare it again with the new values. Removing a ramp detaches the connection from the site.

## GRE tunnel

A GRE tunnel carries the traffic between Cloudflare and a router in your network:

```ts [infra/network.ts]
export const leedsGre = new magicTransit.MagicTransitGreTunnel("gre:leeds", {
  config: {
    TunnelName: "leeds-gre-1",
    CloudflareGreEndpoint: "<Cloudflare's address>",
    CustomerGreEndpoint: "203.0.113.1",
    InterfaceAddress: "10.213.0.8/31",
    HealthCheck: {
      enabled: true,
      type: "reply",
      rate: "mid",
      direction: "unidirectional",
    },
  },
});
```

`TunnelName` must be unique among your GRE and IPsec tunnels, without spaces or special characters. In `HealthCheck`, write `target` as a string, because Cloudflare returns it in that form.

> **Don't use this class for a tunnel with BGP.** Notation doesn't manage the `bgp` settings, which can contain a secret key. Cloudflare doesn't say whether an update keeps BGP settings that were made outside Notation. An update could remove them and stop the routes, and deploy wouldn't notice.

The rules for [a WAN or a LAN](#site-lan) apply here too: write every setting that you care about, and don't expect to remove one again. Removing a tunnel from your code stops its traffic without asking for approval. Remove its routes first.

## Route

A route sends the traffic for a prefix to a next hop, such as your side of a tunnel:

```ts [infra/network.ts]
export const leedsRoute = new magicTransit.MagicTransitRoute("route:leeds", {
  config: {
    Prefix: "10.0.0.0/16",
    Nexthop: "10.213.0.9", // ← the other address of the tunnel's /31
    Priority: 100,
    Description: "Leeds office",
  },
  dependencies: { leedsGre },
});
```

The longest matching prefix wins, and then the lowest `Priority`. Between routes that are equal, `Weight` divides the traffic. `Scope` limits a route to some data centers or regions.

**A change affects live traffic at once.** Deploy changes every parameter in place, and doesn't ask for approval when you remove a route. Plan and deploy refuse to remove `Description`, `Scope` or `Weight`. An update might also reset one that was set outside Notation.

## Redundancy group

A redundancy group holds tunnels that can stand in for each other:

```ts [infra/network.ts]
export const leedsTunnels = new magicTransit.MagicTransitRedundancyGroup(
  "tunnels:leeds",
  {
    config: {
      RedundancyGroupName: `${app}--${stage}--leeds`,
      Description: "Both lines into the Leeds office",
      Members: [
        { id: "<GRE tunnel ID>", type: "gre" },
        { id: "<IPsec tunnel ID>", type: "ipsec" },
      ],
    },
  },
);
```

**Deploy can't notice a change of the members outside Notation**, because Cloudflare returns them in another form. It sends your list again when you change the group in code.

## BGP filter profile

A GRE or IPsec tunnel can exchange routes with your network over BGP. A filter profile decides which of these routes pass. This one accepts only the routes of the office:

```ts [infra/network.ts]
export const officeRoutes = new magicTransit.MagicTransitBgpFilterProfile(
  "bgp-filter:office",
  {
    config: {
      BgpFilterProfileName: `${app}--${stage}--office`,
      MatchAction: "allow", // ← rejects every route that matches no target
      Targets: ["10.0.0.0/16", "10.1.0.0/16+"],
    },
  },
);
```

With `"deny"`, the profile rejects the routes that match and accepts the others. A target matches in one of these ways:

| Target | Matches |
| :--- | :--- |
| `10.0.0.0/16` | Only this prefix |
| `10.0.0.0/16+` | This prefix and every smaller range in it |
| `10.0.0.0/16{24}` | Every `/24` in the prefix |
| `10.0.0.0/16{20,24}` | Every `/20` to `/24` in the prefix |

`BgpFilterProfileName` must be unique in the account. Notation doesn't assign the profile to a tunnel. Do that in the Cloudflare dashboard.

**A change affects live routes at once**, because Cloudflare applies it to every tunnel that uses the profile. Cloudflare refuses to delete a profile while a tunnel uses it. If Cloudflare returns the targets in another order than your code, every deploy tries to change them back.

## Endpoint health check

An endpoint health check pings an address in your network from Cloudflare:

```ts [infra/network.ts]
export const leedsPing = new magicTransit.MagicTransitEndpointHealthCheck(
  "ping:leeds",
  {
    config: {
      HealthCheckName: "Leeds router",
      Endpoint: "203.0.113.10",
      CheckType: "icmp",
    },
  },
);
```

To monitor a prefix that Cloudflare advertises for you, choose an address inside that prefix that answers pings. The check only measures. It doesn't change which tunnel Cloudflare uses.

## DNS protection rule

A DNS protection rule sets how Cloudflare treats a flood of DNS queries to your network. Start in monitoring mode, which reports attacks without blocking them:

```ts [infra/ddos.ts]
import { magicTransit } from "@notation/cloudflare/resources";

export const dnsRule = new magicTransit.MagicTransitDnsProtectionRule(
  "ddos:dns",
  {
    config: {
      Scope: "global",
      RuleName: "global",
      Mode: "monitoring",
      RateSensitivity: "medium",
      BurstSensitivity: "medium",
      ProfileSensitivity: "low",
      BlockAnyQueries: false,
    },
  },
);
```

`Scope` is `"global"`, `"region"` or `"datacenter"`. For a region or a data center, `RuleName` is its code, such as `"WEUR"`.

`Scope` and `RuleName` of a rule can't change, so deploy refuses a new value. It also doesn't notice if they differ from your code. To move a rule, remove it and deploy, then declare the new one. **Your network has no protection from this rule in between.**

It isn't known whether Cloudflare refuses a second rule for the same scope. Check the dashboard for existing rules before the first deploy.

## TCP protection rules

Advanced TCP Protection stops two kinds of attack, and each has its own rules. In a SYN flood, the attacker opens connections and never finishes them. In the other kind, packets arrive that belong to no open connection.

```ts [infra/ddos.ts]
export const synRule = new magicTransit.MagicTransitSynProtectionRule(
  "ddos:syn",
  {
    config: {
      Scope: "region",
      RuleName: "WEUR",
      Mode: "monitoring",
      RateSensitivity: "medium",
      BurstSensitivity: "medium",
    },
  },
);

export const flowRule = new magicTransit.MagicTransitTcpFlowProtectionRule(
  "ddos:tcp-flow",
  {
    config: {
      Scope: "region",
      RuleName: "WEUR",
      Mode: "monitoring",
      RateSensitivity: "low",
      BurstSensitivity: "low",
    },
  },
);
```

Create a rule of each kind before you turn on Advanced TCP Protection. As with DNS rules, `Scope` and `RuleName` can't change.

`MagicTransitSynProtectionRule` also takes an optional `MitigationType`. Cloudflare doesn't document its values, and you can't remove it again once it is deployed.

## TCP protection filters

A filter sets another mode for the traffic that matches an expression. Cloudflare checks filters before rules, so a filter wins. This filter turns SYN flood protection off for one range:

```ts [infra/ddos.ts]
export const synFilter = new magicTransit.MagicTransitSynProtectionFilter(
  "ddos:syn-lab",
  {
    config: {
      Expression: "ip.dst in { 192.0.2.0/24 }",
      Mode: "disabled", // ← this range has no SYN flood protection
    },
  },
);
```

`MagicTransitTcpFlowProtectionFilter` takes the same parameters for the TCP flow rules. Deploy changes both kinds of filter in place.

## Protected prefix

Advanced DDoS Protection covers the prefixes that you select. This adds one, and leaves a smaller range in it unprotected:

```ts [infra/ddos.ts]
export const network = new magicTransit.MagicTransitTcpProtectionPrefix(
  "ddos:network",
  {
    config: {
      Prefix: "203.0.113.0/24",
      Comment: "Leeds network",
      Excluded: false,
    },
  },
);

export const lab = new magicTransit.MagicTransitTcpProtectionPrefix("ddos:lab", {
  config: {
    Prefix: "203.0.113.128/26",
    Comment: "Load tests",
    Excluded: true, // ← this range has no protection
  },
});
```

`Prefix` must be one of your approved Magic Transit prefixes, or a part of one. Deploy changes `Comment` and `Excluded` in place, and refuses a new `Prefix`.

**Removing a prefix from your code stops its protection.** Advanced DNS Protection then also stops collecting data about the prefix's DNS queries.

## Allowlist prefix

Traffic from an allowlisted prefix skips the TCP protection rules. Allowlist only sources that you trust:

```ts [infra/ddos.ts]
export const partner = new magicTransit.MagicTransitTcpProtectionAllowlistPrefix(
  "ddos:allow-partner",
  {
    config: {
      Prefix: "203.0.113.0/26",
      Comment: "Partner office",
      Enabled: true,
    },
  },
);
```

Deploy changes `Comment` and `Enabled` in place, and refuses a new `Prefix`. To change the prefix, declare a second one, deploy, and then remove the first.

## Resources that already exist

Deploy never searches for an existing resource to take over. If a deploy stops while it creates one, the next deploy creates it again (except for a [NetFlow configuration](#netflow)) and prints a warning. The account can then have two of them. Delete the one that Notation doesn't know about in the Cloudflare dashboard. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

Every class derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. None of these resources can move to another account, so deploy refuses a change to it. An immutable parameter can't change after the first deploy.

`magicTransit.MagicTransitSite` outputs `SiteId`:

| Parameter | Description |
| :--- | :--- |
| `SiteName` | Required name |
| `ConnectorId` | ID of the connector |
| `SecondaryConnectorId` | ID of the second connector of a high availability site |
| `HaMode` | Whether the site is highly available |
| `Location` | Latitude and longitude as strings, `{ lat, lon }` |
| `Description` | Description |

`magicTransit.MagicTransitSiteAcl` outputs `SiteAclId`:

| Parameter | Description |
| :--- | :--- |
| `SiteId` | Required, immutable ID of the site |
| `SiteAclName` | Required name |
| `Lan1`, `Lan2` | Required LANs, each `{ lan_id, ports?, port_ranges?, subnets? }` |
| `Protocols` | List of `"tcp"`, `"udp"` and `"icmp"` |
| `ForwardLocally` | `true` keeps the traffic in the site, and `false` sends it through Cloudflare |
| `Unidirectional` | `true` allows the traffic in only one direction |
| `Description` | Description |

`magicTransit.MagicTransitSiteWan` outputs `SiteWanId`:

| Parameter | Description |
| :--- | :--- |
| `SiteId` | Required, immutable ID of the site |
| `Physport` | Required number of the port |
| `WanName` | Name |
| `Priority` | Priority of the WAN |
| `StaticAddressing` | `{ address, gateway_address, secondary_address?, secondary_gateway_address? }` |
| `VlanTag` | VLAN ID |
| `HealthCheckRate` | `"low"`, `"mid"` or `"high"` |
| `ProvisionedDownloadKbps`, `ProvisionedUploadKbps` | Speed of the connection, 1 to 1000000000 kilobits per second |
| `LoadBalanceInnerFlows` | Sends Cloudflare's `load_balance_inner_flows` setting |

`magicTransit.MagicTransitSiteLan` outputs `SiteLanId`:

| Parameter | Description |
| :--- | :--- |
| `SiteId` | Required, immutable ID of the site |
| `LanName` | Name |
| `Physport`, `BondId` | Number of the port or of the bond |
| `VlanTag` | VLAN ID |
| `StaticAddressing` | `{ address, secondary_address?, virtual_address?, dhcp_relay?, dhcp_server? }` |
| `Nat` | `{ static_prefix? }` |
| `RoutedSubnets` | List of `{ prefix, next_hop, nat? }` |
| `RemoteSubnets` | List of `{ local_alias_prefix, remote_prefix }` |
| `HaLink` | Whether two connectors use this LAN to check each other. Only one LAN of a site can |
| `IsBreakout`, `IsPrioritized` | Whether traffic from this LAN goes straight to the internet, or gets priority |

`magicTransit.MagicTransitSiteNetflowConfig` has no output of its own. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `SiteId` | Immutable ID of the site |
| `CollectorIp` | IPv4 address of the collector |
| `CollectorPort` | UDP port of the collector, 1 to 65535 |
| `SamplingRate` | 1 to 10000. `1` samples every packet |
| `ActiveTimeout` | Seconds for active flows, 1 to 5400 |
| `InactiveTimeout` | Seconds for inactive flows, 1 to 5400 |

`magicTransit.MagicTransitCf1Site` outputs `Cf1SiteId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `Cf1SiteName` | Name, unique in the account |
| `Description` | Description |
| `Location` | `{ lat, long, name }`, with the coordinates as numbers and the name of the nearest town |

`magicTransit.MagicTransitCf1SiteRamp` outputs `Cf1SiteRampId`. Every parameter is required and immutable:

| Parameter | Description |
| :--- | :--- |
| `Cf1SiteId` | ID of the Cloudflare One site |
| `RampType` | `"gre"`, `"ipsec"`, `"gre_interconnect"`, `"mpls_interconnect"` or `"mconn"` |
| `SourceRampId` | ID of the tunnel, interconnect or connector link |

`magicTransit.MagicTransitGreTunnel` outputs `GreTunnelId`:

| Parameter | Description |
| :--- | :--- |
| `TunnelName` | Required name, unique among GRE and IPsec tunnels |
| `CloudflareGreEndpoint`, `CustomerGreEndpoint` | Required public addresses of the two ends |
| `InterfaceAddress` | Required `/31` range inside the tunnel |
| `InterfaceAddress6` | `/127` IPv6 range inside the tunnel |
| `HealthCheck` | `{ enabled?, rate?, type?, direction?, target? }` |
| `AutomaticReturnRouting` | Whether replies go back through the tunnel that the request came from |
| `Mtu`, `Ttl` | Largest packet in bytes, and number of hops |
| `Description` | Description |

`magicTransit.MagicTransitRoute` outputs `RouteId`:

| Parameter | Description |
| :--- | :--- |
| `Prefix` | Required range of destination addresses |
| `Nexthop` | Required address that gets the traffic |
| `Priority` | Required. The lowest number wins |
| `Weight` | Share of the traffic between equal routes |
| `Scope` | `{ colo_names?, colo_regions? }` |
| `Description` | Description |

`magicTransit.MagicTransitRedundancyGroup` outputs `RedundancyGroupId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `RedundancyGroupName` | Name of 1 to 255 characters |
| `Description` | Description of at most 1024 characters |
| `Members` | List of `{ id, type }`. The type is `"gre"`, `"ipsec"` or `"cni"` |

`magicTransit.MagicTransitBgpFilterProfile` outputs `BgpFilterProfileId`:

| Parameter | Description |
| :--- | :--- |
| `BgpFilterProfileName` | Required name of 1 to 255 characters, unique in the account |
| `MatchAction` | Required. `"allow"` or `"deny"` |
| `Targets` | Required list of at most 1,000 prefixes, without duplicates |
| `Description` | Description of at most 1024 characters. Defaults to `""` |

`magicTransit.MagicTransitEndpointHealthCheck` outputs its ID. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `HealthCheckName` | Name |
| `Endpoint` | IP address to ping |
| `CheckType` | `"icmp"` |

The protection rules output their ID. Every parameter except `MitigationType` is required:

| Parameter | Description |
| :--- | :--- |
| `Scope` | Immutable. `"global"`, `"region"` or `"datacenter"` |
| `RuleName` | Immutable. The code of the region or data center |
| `Mode` | `"enabled"`, `"disabled"` or `"monitoring"` |
| `RateSensitivity`, `BurstSensitivity` | `"low"`, `"medium"` or `"high"` |
| `ProfileSensitivity` | DNS rules only. `"low"`, `"medium"`, `"high"` or `"very_high"` |
| `BlockAnyQueries` | DNS rules only. Whether to block DNS queries of the type `ANY` |
| `MitigationType` | SYN rules only. Optional |

The protection filters output their ID. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `Expression` | Which traffic matches |
| `Mode` | `"enabled"`, `"disabled"` or `"monitoring"` |

`magicTransit.MagicTransitTcpProtectionPrefix` outputs `TcpProtectionPrefixId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `Prefix` | Immutable range, such as `"203.0.113.0/24"` |
| `Comment` | Description |
| `Excluded` | `false` protects the range, and `true` leaves it unprotected |

`magicTransit.MagicTransitTcpProtectionAllowlistPrefix` outputs its ID. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `Prefix` | Immutable range, such as `"203.0.113.0/26"` |
| `Comment` | Description |
| `Enabled` | Whether the prefix skips protection |

Notation doesn't check the values of `Scope`, `Mode`, the sensitivities, or the ranges of the numbers. Cloudflare refuses a wrong value during the deploy.
