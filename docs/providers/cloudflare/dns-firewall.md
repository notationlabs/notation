# DNS Firewall

Cloudflare DNS Firewall protects nameservers that you run yourself. A cluster is a set of Cloudflare IP addresses. DNS queries go to these addresses first, and Cloudflare answers from its cache or asks your nameservers. It is a paid addition for Enterprise accounts.

> **This resource is Untested.** Notation's test account doesn't have DNS Firewall, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

Deploying a cluster requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **DNS Firewall Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Declare a cluster

`dnsFirewall.DnsFirewallCluster` from `@notation/cloudflare/resources` (**Untested**) manages a cluster. This one protects two nameservers:

```ts [infra/nameservers.ts]
import { deployment } from "@notation/core";
import { dnsFirewall } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const nameservers = new dnsFirewall.DnsFirewallCluster("cluster:dns", {
  config: {
    ClusterName: `${app}--${stage}--dns`,
    UpstreamIps: ["192.0.2.10", "198.51.100.10"],
    AttackMitigation: { enabled: true, only_when_upstream_unhealthy: true },
  },
});
```

The output `DnsFirewallIps` has the addresses of the cluster. The cluster gets no traffic until you do these steps:

1. Point the `A` and `AAAA` records of your nameservers, and the glue records at your registrar, at the addresses.
2. Let the firewall of your nameservers accept port 53, on TCP and UDP, only from Cloudflare's addresses.

## Change or delete a cluster

Deploy changes a cluster in place. When you remove an optional parameter from your code, deploy sets it back as the [reference](#reference) describes. Deploy doesn't notice a value that someone sets outside Notation for a parameter that isn't in your code, unless the parameter has a default.

- **Set both members of `AttackMitigation`.** If Cloudflare returns a member that your code leaves out, every deploy tries to change the cluster.
- **A new `DnsFirewallIpCount`** needs a new cluster, so deploy refuses it. Cloudflare doesn't return the number, so deploy can't notice if it differs from your code.
- **A delete** loses the addresses, and a new cluster gets other ones. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve it. Change your nameserver and glue records first, because your domains stop resolving if they still point at the cluster.

## Clusters that already exist

Deploy never searches for an existing cluster to take over. If a deploy stops while it creates one, the next deploy creates it again and prints a warning. The account can then have two of them. Delete the one that Notation doesn't know about in the Cloudflare dashboard. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`dnsFirewall.DnsFirewallCluster` (`cloudflare/dns-firewall/DnsFirewallCluster`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. A cluster can't move to another account, so deploy refuses a change to it. It accepts these config parameters:

| Parameter | Description | After you remove it |
| :--- | :--- | :--- |
| `ClusterName` | Required name of 1 to 160 characters | |
| `UpstreamIps` | Required list of the IPv4 and IPv6 addresses of your nameservers | |
| `AttackMitigation` | `{ enabled, only_when_upstream_unhealthy }`. Refuses queries of a random prefix attack, always or only while your nameservers don't answer | Turned off |
| `DeprecateAnyRequests` | Whether to refuse queries of the type `ANY` | `false` |
| `EcsFallback` | Whether to send your nameservers the resolver's subnet when a query has no client subnet | `false` |
| `MaximumCacheTtl` | Longest time in the cache, 30 to 36000 seconds. Defaults to `900` | `900` |
| `MinimumCacheTtl` | Shortest time in the cache, 30 to 36000 seconds. Defaults to `60` | `60` |
| `NegativeCacheTtl` | Time in the cache of `REFUSED`, `NXDOMAIN` and `SERVFAIL` answers, 30 to 36000 seconds | `30` |
| `Ratelimit` | Most queries each second that a Cloudflare data center sends to your nameservers, 100 to 1000000000 | No limit |
| `Retries` | How often to ask your nameservers again, 0 to 2. Defaults to `2` | `2` |
| `DnsFirewallIpCount` | Immutable number of IPv4 addresses of the cluster, 1 to 10. Cloudflare uses 2 by default | Refused |

It outputs `ClusterId` and `DnsFirewallIps`. Notation doesn't check the ranges of the numbers. Cloudflare refuses a wrong value during the deploy.
