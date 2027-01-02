# Health Checks

A Cloudflare health check sends a request to your server at an interval, from data centers around the world. Cloudflare can then [notify](./notifications.md#notification-policy) you when the server stops answering. A health check doesn't move traffic to another server. Use a [load balancer](./load-balancers.md) for that.

> **This resource is Untested.** Cloudflare's Free plan has no health checks, so the resource only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

Deploying a health check requires a `CLOUDFLARE_API_TOKEN` with the **Health Checks Write** permission on the zone (see [Cloudflare Overview](./overview.md)). A Pro zone can have 10 health checks, a Business zone 50 and an Enterprise zone 1,000.

## Declare a health check

Declare a health check with `healthchecks.HealthCheck` (**Untested**) from `@notation/cloudflare/resources`. This one requests a page of a shop every minute:

```ts [infra/health.ts]
import { healthchecks } from "@notation/cloudflare/resources";

export const shop = new healthchecks.HealthCheck("health:shop", {
  config: {
    ZoneId: "<zone ID>",
    HealthCheckName: "shop",
    Address: "origin.example.com",
    Type: "HTTPS",
    CheckRegions: ["WEU", "ENAM"],
    HttpConfig: {
      method: "GET",
      path: "/health",
      port: 443,
      expected_codes: ["200"],
      expected_body: "",
      follow_redirects: false,
      allow_insecure: false,
    },
  },
});
```

Three data centers of each region send requests, so more regions mean more requests to your server. Set every member of `HttpConfig` or `TcpConfig`. Cloudflare fills in the ones that you leave out, and each deploy would then try to remove them.

**`HttpConfig` can't have `header`**, because a header can contain a password, and deploy can't protect it there. So a health check can't sign in to your server or send a `Host` header. For `HTTPS`, Cloudflare then doesn't send a server name to your server. If you set headers in the dashboard, a deploy that changes the health check might remove them.

## Change or delete a health check

Deploy changes everything except `ZoneId` in place. If you remove a number, `Type`, `Suspended` or `Description` from your code, it goes back to its default. Deploy refuses to remove `CheckRegions`, `HttpConfig` or `TcpConfig`, because Cloudflare doesn't document how an update resets them. To change from HTTP to TCP, declare another health check and then remove the first one.

Deploy deletes a health check without asking. You then get no more notifications about the server.

Deploy never searches for an existing health check to take over. If a deploy stops while it creates one, the next deploy creates it again and prints a warning. Delete the one that Notation doesn't know about in Cloudflare. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

`healthchecks.HealthCheck` (`cloudflare/healthchecks/HealthCheck`) outputs `HealthCheckId`, and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `ZoneId` | Required, immutable ID of the zone |
| `HealthCheckName` | Required name of letters, digits, `-` and `_` |
| `Address` | Required hostname or IP address of the server |
| `Type` | `"HTTP"`, `"HTTPS"` or `"TCP"`. Defaults to `"HTTP"` |
| `CheckRegions` | Regions to send requests from. Cloudflare chooses one if you leave it out. `"ALL_REGIONS"` needs a Business plan |
| `HttpConfig` | For HTTP and HTTPS, `{ method, path, port, expected_codes, expected_body, follow_redirects, allow_insecure }` |
| `TcpConfig` | For TCP, `{ method: "connection_established", port }` |
| `Interval` | Seconds between checks. Defaults to 60 |
| `Timeout` | Seconds before a check fails. Defaults to 5 |
| `Retries` | Retries after a timeout. Defaults to 2 |
| `ConsecutiveFails`, `ConsecutiveSuccesses` | Checks in a row that change the health. Both default to 1 |
| `Suspended` | Whether to stop the checks. Defaults to `false` |
| `Description` | Description |
