# Load Balancers

A Cloudflare load balancer sends each visitor to a pool, which is a group of servers. A monitor probes the servers of a pool, so that the load balancer can avoid a pool that is down. Load Balancing is a paid product.

> **These resources are Untested.** Notation hasn't run them against Cloudflare. They only follow Cloudflare's documentation, so try them on a stage without production traffic first. Deploy refuses any change that would replace one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Function | Manages | Status |
| :--- | :--- | :--- |
| [`load_balancer_monitor`](#monitor) | A health check that the pools of an account can use | **Untested** |
| [`user_load_balancer_monitor`](#user-monitor) | A health check that belongs to your Cloudflare user | **Untested** |
| [`load_balancer_monitor_group`](#monitor-group) | Several monitors that decide together | **Untested** |

`notation.cloudflare` has no function for a load balancer or a pool. Create them in the Cloudflare dashboard.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Load Balancing: Monitors and Pools Write** permission (see [Cloudflare Overview](./overview.md)).

## Monitor

Call `notation.cloudflare.load_balancer_monitor` inside an infrastructure function that `needs { notation.cloudflare.Infra }`. This monitor requests a page from each server of a shop and checks the status code:

```blood [infra/shop.blood]
pub fn declare_health() needs { notation.cloudflare.Infra } {
    let health = notation.cloudflare.load_balancer_monitor(
        id: "shop",
        monitor_type: .Some(.Https),
        path: .Some("/health"),
        expected_codes: .Some("200"),
        interval: .Some(60),
    )
}
```

`health.monitor_id()` is an [output](../../core/outputs-and-contributions.md) with the ID that Cloudflare gives the monitor. After the deploy, choose the monitor for your pools in the dashboard.

Deploy changes the monitor in place, and clears an option that you remove from your code. It doesn't notice a value that someone sets outside Notation for an option that isn't in your code.

**Deleting a monitor deletes its ID**, which your pools use, so deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve it. Cloudflare doesn't document what happens to a pool that still uses the monitor. Choose another monitor for the pool first.

## User monitor

`user_load_balancer_monitor` takes the same options. Its monitor belongs to the Cloudflare user who owns the API token instead of the account. Always deploy it with a token of the same user. With another token, Cloudflare can't find the monitor, and deploy might create another one.

## Monitor group

With a monitor group, several monitors check the servers of a pool. A server is down if more than half of them say so. The group needs an Enterprise plan. This one uses the monitor `health` from above:

```blood [infra/shop.blood]
let checks = notation.cloudflare.load_balancer_monitor_group(
    id: "shop-checks",
    description: "Checks of the shop",
    members: [
        .{
            monitor_id: .Output(health.monitor_id()),
            enabled: true,
            must_be_healthy: true, // ← the server is down if this check fails
            monitoring_only: false, // ← true means that the check has no vote
        },
    ],
)
```

`checks.monitor_group_id()` is the ID of the group. Choose the group for your pools in Cloudflare. Deploy changes the group in place. Deploy and destroy ask you to approve a delete, because pools use the ID. Choose another monitor for the pools first.

## Resources that already exist

Deploy never takes over an existing resource. If a deploy stops while it creates one, check the Cloudflare dashboard for a copy that Notation doesn't know about. See [Recovery](../../core/recovery.md).

## Reference

`load_balancer_monitor(options: LoadBalancerMonitorOptions) -> LoadBalancerMonitor` declares `cloudflare/load-balancers/LoadBalancerMonitor`, and `monitor_id()` returns its ID. `user_load_balancer_monitor(options: UserLoadBalancerMonitorOptions) -> UserLoadBalancerMonitor` declares `cloudflare/load-balancers/UserLoadBalancerMonitor`, and `user_monitor_id()` returns its ID. Only `id` is required:

| Option | Description |
| :--- | :--- |
| `id` | Resource ID in state, of 1 to 64 bytes |
| `monitor_type` | `.Http`, `.Https`, `.Tcp`, `.UdpIcmp`, `.IcmpPing` or `.Smtp`. Cloudflare uses `.Http` by default, and the last three need Enterprise |
| `path` | Path to request |
| `port` | Port to connect to. Cloudflare needs it for `.Tcp`, `.UdpIcmp` and `.Smtp` |
| `method` | HTTP method, or `connection_established` for TCP |
| `header` | Map of header names to JSON lists of values. It can't change `User-Agent` |
| `expected_codes` | Status code or range that counts as healthy, such as `2xx` |
| `expected_body` | Text to find in the first 10 KB of the response |
| `follow_redirects` | Whether to follow redirects |
| `allow_insecure` | Whether to accept an invalid certificate |
| `probe_zone` | Name of a zone whose settings the probe uses |
| `interval` | Seconds between checks, at most 3600. The minimum is 60 on Pro, 15 on Business and 10 on Enterprise |
| `timeout` | Seconds before a check fails |
| `retries` | Retries after a timeout |
| `consecutive_down`, `consecutive_up` | Number of checks in a row that change the health of a server |
| `description` | Description |

`load_balancer_monitor_group(options: LoadBalancerMonitorGroupOptions) -> LoadBalancerMonitorGroup` declares `cloudflare/load-balancers/LoadBalancerMonitorGroup`, and `monitor_group_id()` returns its ID. Every option is required:

| Option | Description |
| :--- | :--- |
| `id` | Resource ID in state, of 1 to 64 bytes |
| `description` | Description |
| `members` | List of `LoadBalancerMonitorGroupMembers`, with `monitor_id`, `enabled`, `must_be_healthy` and `monitoring_only` |
