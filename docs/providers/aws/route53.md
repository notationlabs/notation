# AWS Route 53

Route 53 answers DNS queries for your domains. A hosted zone holds the DNS records of a domain, and a health check lets Route 53 leave out a server that is down.

> **These resources are Untested.** They only follow AWS's documentation. Try them with a domain that no production traffic uses first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still update and destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`AmazonRoute53HostedZone`](#hosted-zone) | The DNS zone of a domain | **Untested** |
| [`AmazonRoute53ResourceRecordSet`](#record-set) | The records with the same name and type | **Untested** |
| [`AmazonRoute53HealthCheck`](#health-check) | A check that records can follow | **Untested** |
| [`AmazonRoute53QueryLoggingConfig`](#query-logging) | The log of the DNS queries of a zone | **Untested** |

Route 53 is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-route53")
```

Import the classes from the path of the service, `@notation/aws/resources/route53`.

## Hosted zone

This creates the public zone of `example.com`:

```ts [infra/dns.ts]
import { AmazonRoute53HostedZone } from "@notation/aws/resources/route53";

export const zone = new AmazonRoute53HostedZone("zone", {
  config: {
    Name: "example.com",
    Comment: "Shop",
    Tags: { team: "shop" },
  },
});
```

The output `NameServers` lists the zone's name servers. Set them at the registrar of the domain. Until then, nobody uses the records of the zone.

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. Lowercase letters, digits, `-` and `_`, without a dot at the end |
| `VPC` | Makes the zone private. `VPCId` and `VPCRegion` are the VPC that can resolve its names |
| `DelegationSetId` | The ID of a reusable delegation set, which gives a public zone its name servers |
| `Comment` | Up to 256 characters |
| `Tags` | Up to 10 tags as an object. Deploy removes a tag that isn't in your code |

Deploy refuses a change of `Name`, `VPC` or `DelegationSetId`.

**An account can have several zones with the same name.** Deploy always creates a new zone, even if you already have one for the domain. If a create is interrupted, check for a zone that it left behind before you deploy again.

**If you delete a zone, its name servers are gone.** A new zone for the domain gets others, and you have to set them at the registrar again. Route 53 refuses to delete a zone that has records other than its own `NS` and `SOA` records, or that has DNSSEC signing or accelerated recovery turned on. Notation never deletes records that it didn't create.

Notation doesn't manage more VPCs of a private zone, its tier, Change Guardrails, public DNS fallback or accelerated recovery. Deploy leaves them as they are.

## Record set

A record set holds all records with the same name and type. This one points `www.example.com` to two servers:

```ts [infra/dns.ts]
import { AmazonRoute53ResourceRecordSet } from "@notation/aws/resources/route53";

new AmazonRoute53ResourceRecordSet("www", {
  config: {
    HostedZoneId: zone.outputRef("Id"),
    Name: "www.example.com", // <- the whole name, with the zone's name
    Type: "A",
    TTL: 300,
    ResourceRecords: [{ Value: "192.0.2.10" }, { Value: "192.0.2.11" }],
  },
});
```

Put quotes inside the value of a `TXT` record, such as `{ Value: '"v=spf1 -all"' }`.

An alias points to an AWS resource, such as a load balancer. It has an `AliasTarget` in place of `TTL` and `ResourceRecords`:

```ts [infra/dns.ts]
new AmazonRoute53ResourceRecordSet("apex", {
  config: {
    HostedZoneId: zone.outputRef("Id"),
    Name: "example.com",
    Type: "A",
    AliasTarget: {
      HostedZoneId: "Z32O12XQLNTSW2", // <- the zone of the load balancer
      DNSName: "shop-1234567890.eu-west-1.elb.amazonaws.com",
      EvaluateTargetHealth: true,
    },
  },
});
```

### Routing policies

With a routing policy, several record sets have the same name and type, and Route 53 chooses one for each query. Give each a `SetIdentifier` of its own, and the parameter of one policy:

| Policy | Parameter |
| :--- | :--- |
| Weighted | `Weight`, from 0 to 255 |
| Latency | `Region` |
| Failover | `Failover`, `"PRIMARY"` or `"SECONDARY"` |
| Multivalue answer | `MultiValueAnswer: true` |
| Geolocation | `GeoLocation`, with `ContinentCode`, or `CountryCode` and optionally `SubdivisionCode` |
| Geoproximity | `GeoProximityLocation`, with `Bias` and one of `AWSRegion`, `LocalZoneGroup` and `Coordinates` |
| IP-based | `CidrRoutingConfig`, with `CollectionId` and `LocationName` |
| Availability Zone affinity | `AZAffinity`, with `LocationType` and `LocationId` |

`HealthCheckId` ties a record set to a [health check](#health-check).

### What deploy does with records

- **It never takes over a record set.** Deploy fails if one with the same name, type and `SetIdentifier` exists. This includes the `NS` and `SOA` records that Route 53 creates with the zone. Notation can't change them.
- **It owns the whole record set.** An update replaces all of its values, so a value that someone added in the AWS console is lost.
- **It refuses a change of `HostedZoneId`, `Name`, `Type` or `SetIdentifier`.** Declare a record set with another ID, and remove the old one.
- **It doesn't wait for the name servers.** A change usually reaches them within 60 seconds. Resolvers can keep the old answer until its TTL is over.

`Name` takes lowercase letters, digits, `-` and `_`, and `*` as the first label.

If each deploy plans the same change, Route 53 stores the value in another form. Use the form that the plan shows as the current value.

## Health check

This check requests `/health` on a server every 30 seconds:

```ts [infra/dns.ts]
import { AmazonRoute53HealthCheck } from "@notation/aws/resources/route53";

export const primary = new AmazonRoute53HealthCheck("primary", {
  config: {
    Type: "HTTPS",
    FullyQualifiedDomainName: "primary.example.com",
    Port: 443,
    ResourcePath: "/health",
    FailureThreshold: 3, // <- unhealthy after 3 failures in a row
  },
});
```

Set `HealthCheckId: primary.outputRef("Id")` in a record set to use it. Each `Type` takes its own parameters, and Route 53 refuses the ones that don't fit:

| `Type` | Checks | Parameters |
| :--- | :--- | :--- |
| `"HTTP"`, `"HTTPS"` | The status of a response | `FullyQualifiedDomainName`, `IPAddress`, `Port`, `ResourcePath`, `EnableSNI`, `Regions` |
| `"HTTP_STR_MATCH"`, `"HTTPS_STR_MATCH"` | Also the text of the response | The same, and `SearchString` |
| `"TCP"` | Whether a connection opens | `FullyQualifiedDomainName`, `IPAddress`, `Port`, `Regions` |
| `"CALCULATED"` | Other health checks | `ChildHealthChecks`, `HealthThreshold` |
| `"CLOUDWATCH_METRIC"` | A CloudWatch alarm | `AlarmIdentifier`, `InsufficientDataHealthStatus` |
| `"RECOVERY_CONTROL"` | A routing control | `RoutingControlArn` |

`Inverted`, `Disabled` and `Tags` fit every type. To check an endpoint in a VPC, set `EndpointType: "PRIVATE"` and a `HealthCheckSourceId`.

Some parameters can't change freely:

| Parameter | What deploy refuses |
| :--- | :--- |
| `Type`, `RequestInterval`, `MeasureLatency`, `EndpointType`, `RoutingControlArn` | Any change |
| `IPAddress` | Adding or removing it. You can change the address |
| `Port`, `SearchString`, `HealthThreshold`, `EnableSNI`, `AlarmIdentifier`, `InsufficientDataHealthStatus`, `HealthCheckSourceId` | Removing it. You can set another value |

To get around this, declare another health check with its own ID, move the record sets to it, and remove the old one.

**Remove a health check from every record set before you delete it.** Route 53 deletes a check that is in use. AWS's documentation disagrees about what happens then: one page says that Route 53 takes the check for healthy, and another says that the routing is unpredictable.

## Query logging

This sends the queries that Route 53 answers for a public zone to CloudWatch Logs:

```ts [infra/dns.ts]
import { AmazonRoute53QueryLoggingConfig } from "@notation/aws/resources/route53";

new AmazonRoute53QueryLoggingConfig("queries", {
  config: {
    HostedZoneId: zone.outputRef("Id"),
    CloudWatchLogsLogGroupArn:
      "arn:aws:logs:us-east-1:123456789012:log-group:/aws/route53/example.com",
  },
});
```

Create these outside Notation first:

- **The log group** must be in `us-east-1`, in the account of the zone.
- **A CloudWatch Logs resource policy** in `us-east-1` must let `route53.amazonaws.com` call `logs:CreateLogStream` and `logs:PutLogEvents` on the log group.

A zone can have one configuration, and deploy fails if it already has one. Deploy refuses to change the zone or the log group. To use another log group, remove the resource and deploy, then add it again with the new ARN. Delete stops the log and keeps the logs that exist.

## AWS permissions

The identity that deploys needs the `route53` actions of each resource that you use:

| Resource | Actions |
| :--- | :--- |
| Hosted zone | `CreateHostedZone`, `GetHostedZone`, `UpdateHostedZoneComment`, `DeleteHostedZone`, `ListTagsForResource`, `ChangeTagsForResource`, and `ec2:DescribeVpcs` for a private zone |
| Record set | `ListResourceRecordSets`, `ChangeResourceRecordSets` |
| Health check | `CreateHealthCheck`, `GetHealthCheck`, `UpdateHealthCheck`, `DeleteHealthCheck`, `ListTagsForResource`, `ChangeTagsForResource` |
| Query logging | `CreateQueryLoggingConfig`, `GetQueryLoggingConfig`, `DeleteQueryLoggingConfig` |
