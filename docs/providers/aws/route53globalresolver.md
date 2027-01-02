# Route 53 Global Resolver

Route 53 Global Resolver answers DNS queries of your offices and devices from addresses that work worldwide. A DNS view holds the settings for a group of clients. An access source lets clients in by IP address, and an access token lets them in by a secret.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                     | Manages                                            | Status       |
| :-------------------------------------------------------- | :------------------------------------------------- | :----------- |
| [`Route53GlobalResolverGlobalResolver`](#global-resolver) | The resolver, its Regions and its addresses        | **Untested** |
| [`Route53GlobalResolverDNSView`](#dns-view)               | The settings for a group of clients                | **Untested** |
| [`Route53GlobalResolverAccessSource`](#access-source)     | IP addresses that can use a DNS view               | **Untested** |
| [`Route53GlobalResolverAccessToken`](#access-token)       | A token for clients that use DNS over HTTPS or TLS | **Untested** |

Route 53 Global Resolver is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-route53globalresolver")
```

Import the classes from the path of the service, `@notation/aws/resources/route53globalresolver`.

The API is in `us-east-2`, wherever the resolver works, so deploy these resources with that Region.

Each class has `Tags`, an object such as `{ team: "network" }`. Deploy removes a tag that isn't in your code. Notation has no resource for firewall rules, domain lists or private hosted zone associations.

## Global resolver

```ts [infra/dns.ts]
import { Route53GlobalResolverGlobalResolver } from "@notation/aws/resources/route53globalresolver";

export const resolver = new Route53GlobalResolverGlobalResolver("dns", {
  config: {
    GlobalResolverName: "offices",
    Regions: ["eu-west-1", "us-east-1"],
  },
});
```

Everything can change. `IpAddressType` is `"IPV4"` if you leave it out. Without `ObservabilityRegion`, AWS keeps no logs of queries. Deploy refuses to remove `Description`, `PublicIpStatus` or `ObservabilityRegion` after you set it.

**With the `PublicIpStatus` `"DISABLED_RELEASED"`, AWS takes back the public addresses.** `"DISABLED_RESERVED"` keeps them, but stops queries over the internet.

**Destroying the resolver also deletes its DNS views, access sources, access tokens and firewall rules**, including those that you created outside Notation.

The outputs are `GlobalResolverId`, `Arn`, `DnsName`, `Ipv4Addresses` and `Ipv6Addresses`.

## DNS view

```ts [infra/dns.ts]
import { Route53GlobalResolverDNSView } from "@notation/aws/resources/route53globalresolver";

export const staff = new Route53GlobalResolverDNSView("dns:staff", {
  config: {
    GlobalResolverId: resolver.outputRef("GlobalResolverId"),
    DNSViewName: "staff",
    DnssecValidation: "ENABLED",
  },
});
```

`DnssecValidation`, `EdnsClientSubnet` and `FirewallRulesFailOpen` are `"DISABLED"` if you leave them out. With `FirewallRulesFailOpen`, queries get through when the firewall rules can't be applied. Everything except the resolver can change, but deploy refuses to remove `Description` after you set it.

Deploy doesn't enable or disable a view, and accepts a disabled one. Before you destroy a view, delete the firewall rules and zone associations that you created outside Notation.

## Access source

This lets an office use the view:

```ts [infra/dns.ts]
import { Route53GlobalResolverAccessSource } from "@notation/aws/resources/route53globalresolver";

export const office = new Route53GlobalResolverAccessSource("dns:office", {
  config: {
    DnsViewId: staff.outputRef("DNSViewId"),
    AccessSourceName: "office",
    Cidr: "203.0.113.0/24",
    Protocol: "DO53",
  },
});
```

`Protocol` is `"DO53"` for plain DNS, `"DOH"` for DNS over HTTPS or `"DOT"` for DNS over TLS. Clients that match no access source get no answer.

For a Cloud WAN network, set `Segment` and `CoreNetworkEndpointId` instead of `Cidr`. These two can't change. Deploy refuses to remove `Cidr`, `IpAddressType` or `AccessSourceName` after you set it.

## Access token

```ts [infra/dns.ts]
import { Route53GlobalResolverAccessToken } from "@notation/aws/resources/route53globalresolver";

export const laptops = new Route53GlobalResolverAccessToken("dns:laptops", {
  config: {
    DnsViewId: staff.outputRef("DNSViewId"),
    AccessTokenName: "laptops",
    ExpiresAt: new Date("2027-12-01T00:00:00Z"),
  },
});
```

**Notation doesn't save or return the value of the token.** Get it from AWS with `GetAccessToken` and the output `AccessTokenId`.

`ExpiresAt` is 30 to 365 days after the deploy, and can't change. Before a token expires, declare a second one with a new resource ID and give it to your clients, then remove the first. **Destroying a token locks out the clients that use it.**

## Permissions

Deploy needs the `Create`, `Get`, `Update` and `Delete` actions of each class that you use, such as `route53globalresolver:CreateDNSView`. For tags it needs `TagResource`, `UntagResource` and `ListTagsForResource`.
