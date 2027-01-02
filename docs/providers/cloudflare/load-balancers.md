# Load Balancers

A Cloudflare load balancer answers for a hostname, such as `shop.example.com`, and sends each visitor to a group of servers. Cloudflare calls such a group a pool. A monitor probes the servers of a pool, so that the load balancer can avoid a pool that is down. Load Balancing is a paid product.

> **These resources are Untested.** Notation's test account doesn't have Load Balancing, so the resources only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`LoadBalancer`](#load-balancer) | The load balancer of a hostname in a zone | **Untested** |
| [`AccountLoadBalancer`](#account-load-balancer) | A load balancer that belongs to the account | **Untested** |
| [`LoadBalancerPool`](#pool) | A group of servers that the load balancers of an account can use | **Untested** |
| [`UserLoadBalancerPool`](#user-pool) | A group of servers that belongs to your Cloudflare user | **Untested** |
| [`LoadBalancerMonitor`](#monitor) | A health check that the pools of an account can use | **Untested** |
| [`UserLoadBalancerMonitor`](#user-monitor) | A health check that belongs to your Cloudflare user | **Untested** |
| [`LoadBalancerMonitorGroup`](#monitor-group) | Several monitors that decide together | **Untested** |

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` (see [Cloudflare Overview](./overview.md)) with these permissions:

| Permission | Needed for |
| :--- | :--- |
| **Load Balancers Write** on the zone | `LoadBalancer` |
| **Load Balancers Account Write** | `AccountLoadBalancer` |
| **Load Balancing: Monitors and Pools Write** | Pools, monitors and monitor groups |

## Load balancer

Declare a load balancer with `loadBalancers.LoadBalancer` from `@notation/cloudflare/resources`. This one sends the visitors of a shop to Europe, and to the US if the servers in Europe are down:

```ts [infra/shop.ts]
import { loadBalancers } from "@notation/cloudflare/resources";

const europe = "<pool ID>"; // ← or the output PoolId of a LoadBalancerPool
const us = "<pool ID>";

export const shop = new loadBalancers.LoadBalancer("lb:shop", {
  config: {
    ZoneId: "<zone ID>",
    LoadBalancerName: "shop.example.com",
    DefaultPools: [europe, us], // ← in the order of preference
    FallbackPool: us, // ← used when every pool is down
    Proxied: true,
    SessionAffinity: "cookie",
    SessionAffinityTtl: 82800, // seconds
    Ttl: 30, // seconds
    Networks: ["<network>"],
  },
});
```

`Networks`, `SessionAffinityTtl` and `Ttl` are required, because Cloudflare doesn't document how to clear them. Cloudflare only uses `Ttl` if `Proxied` is `false`. It doesn't document the values of `Networks`, so read them from a load balancer that you made in the dashboard.

Deploy changes every parameter except `ZoneId` in place. **An update also resets the optional parameters that your code leaves out**, including values that someone set in the dashboard. `Enabled` goes back to `true`, `Proxied` to `false` and `SessionAffinity` to `"none"`. The maps and lists become empty. Deploy doesn't notice such a value before that, so set each parameter that matters to you in your code.

**An enabled load balancer takes over its hostname** from a DNS record with the same name. If you disable or remove the load balancer, visitors reach the DNS record again. Without a record, their requests fail. Deploy deletes a load balancer without asking, because you can create it again from your code.

## Account load balancer

`loadBalancers.AccountLoadBalancer` takes the same parameters. It has no `ZoneId`, and its name is `AccountLoadBalancerName`:

```ts [infra/shop.ts]
export const internalShop = new loadBalancers.AccountLoadBalancer(
  "lb:internal-shop",
  {
    config: {
      AccountLoadBalancerName: "shop.internal.example.com",
      DefaultPools: [europe],
      FallbackPool: us,
      SessionAffinityTtl: 82800,
      Ttl: 30,
      Networks: ["<network>"],
    },
  },
);
```

## Pool

A pool is a group of servers, which Cloudflare calls origins. This pool has two servers in Europe, and uses the [monitor](#monitor) `health`, which the file must declare first:

```ts [infra/shop.ts]
export const europePool = new loadBalancers.LoadBalancerPool("pool:europe", {
  config: {
    PoolName: "shop-europe",
    Origins: [
      { name: "paris", address: "192.0.2.10", enabled: true, weight: 1 },
      { name: "berlin", address: "192.0.2.11", enabled: true, weight: 1 },
    ],
    MinimumOrigins: 1, // ← with fewer healthy servers, the pool is down
    Monitor: health.outputRef("MonitorId"),
  },
});
```

Pass `europePool.outputRef("PoolId")` to `DefaultPools` of a load balancer. Each `name` and each `address` can appear only once in a pool. An internal address needs `virtual_network_id`. Set either `Monitor` or `MonitorGroup`, and not both.

Deploy changes everything in place, and **an update changes which servers get the traffic**. Cloudflare removes each setting that your code leaves out, also one that someone set in the dashboard. Deploy doesn't notice such a setting before that. Cloudflare can also fill in the members that you leave out of an object, such as `port` of an origin or `default_policy` of `LoadShedding`. If every deploy updates the pool, set these members in your code.

**Deleting a pool deletes its ID**, so deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve it. Cloudflare refuses the delete while a load balancer uses the pool, also for only some countries. Remove the pool from every load balancer first.

## User pool

`loadBalancers.UserLoadBalancerPool` takes the same parameters as `LoadBalancerPool`. Its pool belongs to the Cloudflare user who owns the API token, and uses a [user monitor](#user-monitor).

**Always deploy it with a token of the same user.** With a token of another user, Cloudflare can't find the pool, and deploy might create another one.

## Monitor

A monitor sends a request to each server of its pools, and checks the answer:

```ts [infra/shop.ts]
export const health = new loadBalancers.LoadBalancerMonitor("monitor:shop", {
  config: {
    MonitorType: "https",
    Path: "/health",
    ExpectedCodes: "200",
    Interval: 60, // seconds
    Header: { Host: ["shop.example.com"] },
  },
});
```

Pass `health.outputRef("MonitorId")` to `Monitor` of a pool. Deploy changes the monitor in place, and clears a parameter that you remove from your code. It doesn't notice a value that someone sets outside Notation for a parameter that isn't in your code.

`MonitorType` is `"http"`, `"https"`, `"tcp"`, `"udp_icmp"`, `"icmp_ping"` or `"smtp"`. The last three need an Enterprise plan. Set `Port` for `"tcp"`, `"udp_icmp"` and `"smtp"`. Notation doesn't check this, and Cloudflare refuses a wrong combination during the deploy.

**Deleting a monitor deletes its ID**, which your pools use. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete. Cloudflare doesn't document what happens to a pool that still uses the monitor, so choose another monitor for the pool first.

## User monitor

`loadBalancers.UserLoadBalancerMonitor` takes the same parameters as `LoadBalancerMonitor`. Its monitor belongs to the Cloudflare user who owns the API token instead of the account. Use it only for pools that belong to the user too.

**Always deploy it with a token of the same user.** With a token of another user, Cloudflare can't find the monitor, and deploy might create another one.

## Monitor group

With a monitor group, several monitors check the servers of a pool. A server is down if more than half of them say so. The group needs an Enterprise plan:

```ts [infra/shop.ts]
export const checks = new loadBalancers.LoadBalancerMonitorGroup("checks:shop", {
  config: {
    Description: "Checks of the shop",
    Members: [
      {
        monitor_id: health.outputRef("MonitorId"),
        enabled: true,
        must_be_healthy: true, // ← the server is down if this check fails
        monitoring_only: false, // ← true means that the check has no vote
      },
    ],
  },
});
```

Pass `checks.outputRef("MonitorGroupId")` to `MonitorGroup` of a pool. Deploy changes the group in place. Deploy and destroy ask you to approve a delete, because pools use the ID of the group. Choose another monitor for the pools first.

## Resources that already exist

Deploy never searches for an existing resource to take over. If a deploy stops while it creates one, the next deploy creates it again and prints a warning. Cloudflare can then have two of them. Delete the one that Notation doesn't know about in the Cloudflare dashboard. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`loadBalancers.LoadBalancer` outputs `LoadBalancerId`, and `loadBalancers.AccountLoadBalancer` outputs `AccountLoadBalancerId`. The members inside an object or a list have the names of [Cloudflare's API](https://developers.cloudflare.com/api/resources/load_balancers/), such as `default_weight`:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | `LoadBalancer` only. Required, immutable ID of the zone |
| `LoadBalancerName`, `AccountLoadBalancerName` | Required hostname |
| `DefaultPools` | Required list of pool IDs, in the order of preference |
| `FallbackPool` | Required ID of the pool to use when every pool is down |
| `Networks` | Required list of networks |
| `SessionAffinityTtl` | Required seconds that a visitor stays with a server. 1800 to 604800 for `"cookie"` and `"ip_cookie"`, and 30 to 3600 for `"header"` |
| `Ttl` | Required seconds that DNS answers are kept, if the load balancer isn't proxied |
| `Enabled` | Whether the load balancer is on. Cloudflare uses `true` by default |
| `Proxied` | Whether the traffic goes through Cloudflare. Cloudflare uses `false` by default |
| `SessionAffinity` | `"none"`, `"cookie"`, `"ip_cookie"` or `"header"` |
| `SessionAffinityAttributes` | Settings of the cookie or the headers |
| `SteeringPolicy` | How to choose a pool. `"off"`, `"geo"`, `"random"`, `"dynamic_latency"`, `"proximity"`, `"least_outstanding_requests"`, `"least_connections"`, or `""` to let Cloudflare choose |
| `CountryPools`, `RegionPools`, `PopPools` | Pool IDs for each country, region or data center. `PopPools` needs Enterprise |
| `RandomSteering` | Weights of the pools |
| `PoolSets` | Pools for the visitors that match a condition. The first match wins |
| `Rules` | Rules that change these settings for some requests. Cloudflare calls this a beta that isn't open to everyone |
| `AdaptiveRouting` | Whether a failed request can move to another pool |
| `LocationStrategy` | How Cloudflare finds the location of a visitor, if the load balancer isn't proxied |
| `Description` | Description |

`loadBalancers.LoadBalancerMonitor` outputs `MonitorId`, and `loadBalancers.UserLoadBalancerMonitor` outputs `UserMonitorId`. Every parameter is optional:

| Parameter | Description |
| :--- | :--- |
| `MonitorType` | Protocol. Cloudflare uses `"http"` by default |
| `Path` | Path to request |
| `Port` | Port to connect to |
| `Method` | HTTP method, or `"connection_established"` for TCP |
| `Header` | Map of header names to lists of values. It can't change `User-Agent` |
| `ExpectedCodes` | Status code or range that counts as healthy, such as `"2xx"` |
| `ExpectedBody` | Text to find in the first 10 KB of the response |
| `FollowRedirects` | Whether to follow redirects |
| `AllowInsecure` | Whether to accept an invalid certificate |
| `ProbeZone` | Name of a zone whose settings the probe uses |
| `Interval` | Seconds between checks, at most 3600. The minimum is 60 on Pro, 15 on Business and 10 on Enterprise |
| `Timeout` | Seconds before a check fails |
| `Retries` | Retries after a timeout |
| `ConsecutiveDown`, `ConsecutiveUp` | Number of checks in a row that change the health of a server |
| `Description` | Description |

`loadBalancers.LoadBalancerPool` outputs `PoolId`, and `loadBalancers.UserLoadBalancerPool` outputs `UserPoolId`. Only the first two parameters are required:

| Parameter | Description |
| :--- | :--- |
| `PoolName`, `UserPoolName` | Required name of letters, digits, `-` and `_`. The name of a `LoadBalancerPool` must be unique in the account |
| `Origins` | Required list of `{ name, address, enabled, weight, port, header, virtual_network_id, flatten_cname }`. `header` can only have `Host` |
| `Enabled` | Whether the pool gets traffic. Cloudflare uses `true` by default |
| `MinimumOrigins` | Healthy servers that the pool needs. Cloudflare uses 1 by default |
| `Monitor` | ID of a monitor |
| `MonitorGroup` | ID of a monitor group |
| `CheckRegions` | Regions that the health checks come from, such as `["WEU"]` |
| `HealthSources` | `["regional", "global"]`, which needs `CheckRegions` |
| `OriginSteering` | `{ policy }`. `"random"`, `"hash"`, `"least_outstanding_requests"` or `"least_connections"` |
| `LoadShedding` | Share of the traffic to move away from the pool |
| `Latitude`, `Longitude` | Location of the servers in degrees |
| `Networks` | List of networks |
| `NotificationFilter` | Which changes of health to send alerts for |
| `NotificationEmail` | Deprecated. It can only be `""` |
| `Description` | Description |

`loadBalancers.LoadBalancerMonitorGroup` outputs `MonitorGroupId`:

| Parameter | Description |
| :--- | :--- |
| `Description` | Required description |
| `Members` | Required list of `{ monitor_id, enabled, must_be_healthy, monitoring_only }`. Each member needs all four |
