# AWS Elastic Load Balancing

An Application, Network or Gateway Load Balancer spreads traffic over your servers. A listener takes connections on one port of the load balancer, and its rules decide where each request goes. Most requests go to a target group, which lists the servers, IP addresses or functions that can answer.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ElasticLoadBalancingV2LoadBalancer`](#load-balancer) | A load balancer, its subnets and its attributes | Tested |
| [`ElasticLoadBalancingV2TargetGroup`](#target-group) | A target group, its health check and its attributes | |
| [`ElasticLoadBalancingV2Listener`](#listener) | A port of a load balancer and its default actions | Tested |
| [`ElasticLoadBalancingV2ListenerRule`](#listener-rule) | A rule that sends some requests elsewhere | Tested |
| [`ElasticLoadBalancingV2ListenerCertificate`](#further-certificates) | A further certificate of a listener | Tested |
| [`ElasticLoadBalancingV2TargetRegistration`](#targets) | A server, IP address or function in a target group | **Untested** |
| [`ElasticLoadBalancingV2TrustStore`](#trust-store) | The CA certificates that a listener checks clients with | **Untested** |
| [`ElasticLoadBalancingV2TrustStoreRevocation`](#revoked-certificates) | A list of client certificates that are no longer valid | **Untested** |

> **The resources marked Untested only follow AWS's documentation.** Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) an untested resource, even with `--override-loss-protection`. You can still update and destroy it.

The load balancer and its listeners, rules and certificates were tested on AWS with an Application Load Balancer. **Network and Gateway Load Balancers are untested.** They only follow AWS's documentation, so try them on a stage without production traffic first.

Elastic Load Balancing is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-elastic-load-balancing-v2")
```

Import the classes from the path of the service, `@notation/aws/resources/elastic-load-balancing-v2`.

Notation doesn't manage capacity reservations, or the sharing of a trust store with other accounts. For the previous generation, see [Classic Load Balancer](./elastic-load-balancing.md).

## Load balancer

This Application Load Balancer is public, stays in two subnets, and writes its access logs to a bucket:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingV2LoadBalancer } from "@notation/aws/resources/elastic-load-balancing-v2";

export const shop = new ElasticLoadBalancingV2LoadBalancer("shop", {
  config: {
    LoadBalancerName: "shop",
    Scheme: "internet-facing",
    Subnets: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
    SecurityGroups: ["sg-0123456789abcdef0"],
    Attributes: {
      "deletion_protection.enabled": "true",
      "access_logs.s3.enabled": "true",
      "access_logs.s3.bucket": "shop-access-logs",
    },
  },
});
```

**A load balancer costs money for as long as it exists.** Deploy waits until it is active, which takes a few minutes. Then point a DNS record at `shop.outputRef("DNSName")`. An alias record in Route 53 also needs `CanonicalHostedZoneId`.

These parameters are fixed when AWS creates the load balancer:

| Parameter | Description |
| :--- | :--- |
| `LoadBalancerName` | Required. Up to 32 letters, digits and hyphens. It can't start with `internal-` |
| `Type` | `"application"`, `"network"` or `"gateway"`. Defaults to `"application"` |
| `Scheme` | `"internet-facing"` or `"internal"`. Leave it out for a gateway |
| `CustomerOwnedIpv4Pool` | The address pool of an Application Load Balancer on an Outpost |

Deploy can change these in place:

| Parameter | Description |
| :--- | :--- |
| `Subnets` | The subnets, with one for each Availability Zone. Set either this or `SubnetMappings` |
| `SubnetMappings` | The subnets of a Network Load Balancer, each with its own address, such as an `AllocationId` |
| `SecurityGroups` | The security groups. A Network Load Balancer that starts without one can't get one later |
| `EnforceSecurityGroupInboundRulesOnPrivateLinkTraffic` | Whether a Network Load Balancer checks PrivateLink traffic, as `"on"` or `"off"` |
| `IpAddressType` | `"ipv4"`, `"dualstack"` or `"dualstack-without-public-ipv4"` |
| `EnablePrefixForIpv6SourceNat` | Source NAT for the UDP listeners of a Network Load Balancer. Defaults to `"off"` |
| `IpamPools` | The `Ipv4IpamPoolId` of the pool for the public addresses |
| `Attributes` | See [Attributes](#attributes) |
| `Tags` | An object with a value for each key |

- **Deletion protection** – With `deletion_protection.enabled` set to `"true"`, Notation refuses to delete the load balancer, and never turns the protection off by itself. Set it to `"false"` and deploy before you remove the load balancer from your code. [`notation destroy`](../../cli/destroy.md) deletes the listeners first, so the protection keeps the load balancer but not its listeners.
- **What a delete removes** – AWS deletes the listeners and rules of the load balancer too, and its DNS name stops working. The targets stay in their target groups.
- **Subnets and security groups** – Deploy deletes the load balancer before the subnets and security groups that it uses. AWS keeps them in use for some minutes after that, and deploy waits for up to 7 minutes. If the delete still fails, run it again later.
- **Gateways** – AWS can't remove a subnet from a Gateway Load Balancer, so deploy refuses that.
- **Static addresses** – Deploy compares the subnets of `SubnetMappings` with AWS, but not their addresses.
- **Capacity** – You can't reserve a minimum capacity with Notation, because AWS charges for the reservation.

## Attributes

An attribute is a setting with a key and a text value. Load balancers, target groups and listeners each have their own. Set them with `Attributes`:

| Resource | For example |
| :--- | :--- |
| Load balancer | `deletion_protection.enabled`, `idle_timeout.timeout_seconds`, `access_logs.s3.enabled`, `load_balancing.cross_zone.enabled` |
| Target group | `deregistration_delay.timeout_seconds`, `stickiness.enabled`, `slow_start.duration_seconds` |
| Listener | `tcp.idle_timeout.seconds`, `routing.http.response.server.enabled` |

**Deploy manages only the attributes that you set.** It repairs them if someone changes them outside Notation, and leaves every other one as it is. Once your code sets an attribute, deploy refuses to remove it, because AWS would keep the value. Set the value that you want instead.

AWS takes attributes only after the create. If it refuses one of them, deploy deletes the new resource, so that you can correct the value and deploy again.

## Target group

This group sends HTTP requests to port 8080 of the targets, and asks each one for `/health` every 15 seconds. A visitor stays with the same target for an hour:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingV2TargetGroup } from "@notation/aws/resources/elastic-load-balancing-v2";

export const web = new ElasticLoadBalancingV2TargetGroup("web", {
  config: {
    TargetGroupName: "shop-web",
    TargetType: "ip",
    Protocol: "HTTP",
    Port: 8080,
    VpcId: "vpc-0123456789abcdef0",
    HealthCheckPath: "/health",
    HealthCheckIntervalSeconds: 15,
    Matcher: { HttpCode: "200-299" },
    Attributes: {
      "deregistration_delay.timeout_seconds": "30",
      "stickiness.enabled": "true",
      "stickiness.type": "lb_cookie",
      "stickiness.lb_cookie.duration_seconds": "3600",
    },
    Tags: { app: "shop" },
  },
});
```

**A new group has no targets.** [Register them](#targets), or let an Auto Scaling group or an ECS service do it. Give `web.outputRef("TargetGroupArn")` to the resources that need the group.

These parameters are fixed when AWS creates the group:

| Parameter                  | Description                                                                         |
| :------------------------- | :---------------------------------------------------------------------------------- |
| `TargetGroupName`          | Required. Up to 32 letters, digits and hyphens. It can't start or end with a hyphen |
| `TargetType`               | `"instance"`, `"ip"`, `"lambda"` or `"alb"`. Defaults to `"instance"`               |
| `VpcId`                    | The VPC of the targets. Required unless `TargetType` is `"lambda"`                  |
| `Protocol`, `Port`         | How the load balancer reaches the targets. Leave out `Port` for a Lambda function   |
| `ProtocolVersion`          | The version of HTTP, for the protocols `"HTTP"` and `"HTTPS"`                       |
| `IpAddressType`            | `"ipv4"` or `"ipv6"`                                                                |
| `TargetControlPort`        | The port of the target control agent, which turns on the target optimizer           |
| `QuicCidEncryptionEnabled` | Whether to encrypt QUIC connection IDs, for the protocols `"QUIC"` and `"TCP_QUIC"` |

Deploy can change these in place:

| Parameter                                          | Description                                                                          |
| :------------------------------------------------- | :----------------------------------------------------------------------------------- |
| `HealthCheckEnabled`                               | Whether AWS checks the targets. Only a group for a Lambda function can turn this off |
| `HealthCheckProtocol`, `HealthCheckPort`           | Where AWS sends the check                                                            |
| `HealthCheckPath`                                  | The path of an HTTP or HTTPS check                                                   |
| `HealthCheckIntervalSeconds`                       | `5` to `300`                                                                         |
| `HealthCheckTimeoutSeconds`                        | `2` to `120`                                                                         |
| `HealthyThresholdCount`, `UnhealthyThresholdCount` | The number of checks in a row that change the state of a target, from `2` to `10`    |
| `Matcher`                                          | The codes of a healthy answer, as `HttpCode` or `GrpcCode`                           |
| `Attributes`                                       | See [Attributes](#attributes)                                                        |
| `Tags`                                             | An object with a value for each key                                                  |

Once your code sets a health check parameter, deploy refuses to remove it, because Notation can't reset it. Set the value that you want instead.

### Replace or destroy a target group

**Deleting a target group removes its targets from it, and loses its attributes.** The servers themselves keep running. A change of a fixed parameter replaces the group, so [loss protection](../../core/reconciliation.md#loss-protection) refuses it unless you pass `--override-loss-protection`. To keep the traffic flowing, declare a second group with another ID and name, move the listener to it, then remove the first.

AWS refuses to delete a group while a listener or a rule uses it.

### Names that are taken

Deploy fails if the account already has a target group with the same name in the Region, and never knowingly takes it over. It searches for the name just before it creates the group. If someone else creates a group with the same name and settings between these two calls, AWS returns that group and deploy takes it for its own.

If a deploy stops while AWS creates the group, the next one can refuse the group that it finds. Check that the group is yours, delete it, then deploy again.

Deploy doesn't compare the fixed parameters with AWS.

## Listener

This listener sends visitors from HTTP to HTTPS:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingV2Listener } from "@notation/aws/resources/elastic-load-balancing-v2";

export const http = new ElasticLoadBalancingV2Listener("http", {
  config: {
    LoadBalancerArn: shop.outputRef("LoadBalancerArn"),
    Protocol: "HTTP",
    Port: 80,
    DefaultActions: [
      {
        Type: "redirect",
        RedirectConfig: {
          Protocol: "HTTPS",
          Port: "443",
          StatusCode: "HTTP_301",
        },
      },
    ],
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `LoadBalancerArn` | Required. Can't change |
| `DefaultActions` | Required. What happens to a request that no rule matches. The last action is `"forward"`, `"redirect"` or `"fixed-response"` |
| `Protocol` | `"HTTP"` or `"HTTPS"` for an Application Load Balancer. `"TCP"`, `"TLS"`, `"UDP"`, `"TCP_UDP"`, `"QUIC"` or `"TCP_QUIC"` for a Network Load Balancer |
| `Port` | 1 to 65535. Leave out `Port` and `Protocol` for a Gateway Load Balancer |
| `Certificates` | The default certificate of an HTTPS or TLS listener, as one `CertificateArn` |
| `SslPolicy` | The TLS versions and ciphers of an HTTPS or TLS listener |
| `AlpnPolicy` | The ALPN policy of a TLS listener |
| `MutualAuthentication` | How the listener checks client certificates, such as with a [trust store](#trust-store) |
| `OidcClientSecret` | The secret of an [OpenID Connect action](#sign-users-in), as a credential |
| `Attributes` | See [Attributes](#attributes) |
| `Tags` | Tags as an object. Deploy removes a tag that isn't in your code |

**Deleting a listener stops the traffic on its port.** Its rules are deleted too, so deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss first.

- **Existing listeners** – Deploy refuses a port that already has a listener. Without `Port`, it refuses a load balancer that has any listener. If someone else creates a listener with the same settings at the same moment, deploy could take it over.
- **Interrupted deploys** – If a deploy stops while it creates the listener, the next one refuses the listener that it finds. Delete that listener if it is yours, then deploy again.
- **Removing a parameter** – Deploy refuses to remove an optional parameter other than `Tags` and `OidcClientSecret`, because AWS would keep the old value. You can set another value.
- **QUIC** – AWS can't change the port of a `"QUIC"` or `"TCP_QUIC"` listener, so deploy refuses that.
- **From HTTPS to HTTP** – Deploy refuses this change, because it would remove the certificate. Declare another listener instead.
- **Repeated changes** – AWS adds defaults to the actions, and deploy ignores the ones that AWS documents. If each deploy still plans the same change, copy the value that the plan shows as the current one.

### Sign users in

An `"authenticate-oidc"` action sends visitors to an identity provider before the next action runs. It needs the client secret of the provider. **Pass the secret as a [credential](../../core/secrets.md) in `OidcClientSecret`**, next to the actions:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingV2Listener } from "@notation/aws/resources/elastic-load-balancing-v2";
import { sources } from "@notation/std/resources";

const clientSecret = new sources.Env("oidc-client-secret", {
  config: { key: "OIDC_CLIENT_SECRET", track: "hmac" },
});

export const https = new ElasticLoadBalancingV2Listener("https", {
  config: {
    LoadBalancerArn: shop.outputRef("LoadBalancerArn"),
    Protocol: "HTTPS",
    Port: 443,
    Certificates: [
      {
        CertificateArn:
          "arn:aws:acm:eu-west-1:123456789012:certificate/12345678-1234-1234-1234-123456789012",
      },
    ],
    DefaultActions: [
      {
        Type: "authenticate-oidc",
        AuthenticateOidcConfig: {
          Issuer: "https://login.example.org",
          AuthorizationEndpoint: "https://login.example.org/authorize",
          TokenEndpoint: "https://login.example.org/token",
          UserInfoEndpoint: "https://login.example.org/userinfo",
          ClientId: "shop",
        },
      },
      { Type: "forward", TargetGroupArn: web.outputRef("TargetGroupArn") },
    ],
    OidcClientSecret: clientSecret.credentials.value, // [!code highlight]
  },
});
```

Notation refuses a secret as plain text, and keeps it out of the state, plans, logs and errors. It also refuses a `ClientSecret` inside the action. All OpenID Connect actions of one listener share the secret. AWS doesn't return it, so deploy can't see if someone changes it outside Notation.

## Listener rule

Requests to `/api/` go to another target group here, but only if they come from your CDN, which adds a secret header to them:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingV2ListenerRule } from "@notation/aws/resources/elastic-load-balancing-v2";

const originSecret = new sources.Env("origin-secret", {
  config: { key: "ORIGIN_SECRET", track: "hmac" },
});

export const api = new ElasticLoadBalancingV2ListenerRule("api", {
  config: {
    ListenerArn: https.outputRef("ListenerArn"),
    Priority: 10,
    Conditions: [
      { Field: "path-pattern", PathPatternConfig: { Values: ["/api/*"] } },
    ],
    SecretHeaders: { "X-Origin-Verify": originSecret.credentials.value }, // [!code highlight]
    Actions: [
      { Type: "forward", TargetGroupArn: apiGroup.outputRef("TargetGroupArn") },
    ],
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `ListenerArn` | Required. Can't change |
| `Priority` | Required. From 1 to 50000. AWS checks the rule with the lowest number first |
| `Conditions` | Required. A request must match each one. The list can be empty if you set `SecretHeaders` |
| `SecretHeaders` | The headers that a request must have with a secret value, by name. Each value is a credential |
| `Actions` | Required. The same actions as those of a [listener](#listener) |
| `OidcClientSecret` | The secret of an [OpenID Connect action](#sign-users-in), as a credential |
| `Transforms` | Rewrites of the host or the URL |
| `Tags` | Tags as an object. Deploy removes a tag that isn't in your code |

**The values in `Conditions` are stored in the state and shown in plans, so never put a secret there.** Deploy refuses a header in `Conditions` whose name suggests a secret, such as `Authorization` or `X-Api-Key`, but it can't recognise every one. In `SecretHeaders`, Notation refuses plain text, and a secret with `*` or `?`, which AWS takes as wildcards.

- **Taken priorities** – If another rule has the priority, deploy waits for about a minute and then fails. It never takes over that rule. To swap two rules, move one to a free priority, deploy, and then set the final numbers.
- **Interrupted deploys** – If a deploy stops while it creates the rule, the next one can find the priority taken. Delete that rule if it is yours, then deploy again.
- **Changes outside Notation** – Deploy can't see another value in a secret header, but it does see a missing header. When another condition changes, deploy sends the value that AWS has for the secret header. To set your own value again, give the credential a new version.
- **Deleting a rule** – The default actions of the listener then handle its requests, so those requests could reach something that the rule kept them from.

## Further certificates

A listener has one default certificate. This adds another, for another domain:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingV2ListenerCertificate } from "@notation/aws/resources/elastic-load-balancing-v2";

export const admin = new ElasticLoadBalancingV2ListenerCertificate("admin", {
  config: {
    ListenerArn: https.outputRef("ListenerArn"),
    CertificateArn:
      "arn:aws:acm:eu-west-1:123456789012:certificate/87654321-4321-4321-4321-210987654321",
  },
});
```

Neither parameter can change. To renew a certificate under another ARN, declare the new one with another ID, deploy, then remove the old one. Deploy refuses a certificate that the listener already has as a further one, and never removes the default certificate.

## Targets

This sends the traffic of the target group `web` to one IP address:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingV2TargetRegistration } from "@notation/aws/resources/elastic-load-balancing-v2";

export const webServer = new ElasticLoadBalancingV2TargetRegistration("web-server", {
  config: {
    TargetGroupArn: web.outputRef("TargetGroupArn"),
    Id: "10.0.1.15",
    Port: 8080,
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `TargetGroupArn` | Required. The target group |
| `Id` | Required. An instance ID, an IP address, or the ARN of a Lambda function or an Application Load Balancer, as the `TargetType` of the group says |
| `Port` | The port of the target. Defaults to the port of the group. Leave it out for a Lambda function |
| `AvailabilityZone` | The zone of an IP address outside the VPC of the group, or `"all"` |
| `QuicServerId` | The server ID of a target for the protocols `"QUIC"` and `"TCP_QUIC"` |

No parameter can change. To swap a target, declare the new one with another ID, deploy, then remove the old one.

- **Before you register** – An EC2 instance must be running. For a Lambda function, first allow Elastic Load Balancing to invoke it.
- **Health** – Deploy doesn't wait until the target passes its health check. Check that the new target is healthy before you remove the old one.
- **Destroy** – AWS sends no new requests to the target. Deploy then waits until the target has finished its open requests, which the `deregistration_delay.timeout_seconds` of the group allows for up to an hour. The server or function itself stays.
- **Registered targets** – Deploy refuses a target that is already registered, such as by an Auto Scaling group or an ECS service, or by a deploy that stopped halfway. If nothing else manages it, deregister it and deploy again. If someone else registers it at the same moment, deploy takes the registration over.
- **Changes outside Notation** – Deploy can't see whether the zone or the QUIC server ID differs from your code.

## Trust store

With mutual TLS, a client proves who it is with a certificate of its own. A trust store holds the CA certificates that a listener of an Application Load Balancer checks those client certificates with. AWS copies them from a PEM file in S3, so upload the file first:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingV2TrustStore } from "@notation/aws/resources/elastic-load-balancing-v2";

export const partners = new ElasticLoadBalancingV2TrustStore("partners", {
  config: {
    Name: "shop-partners",
    CaCertificatesBundleS3Bucket: "shop-certificates",
    CaCertificatesBundleS3Key: "partners-2027-01.pem",
  },
});
```

**The listener has to name the trust store.** Its `MutualAuthentication` makes the association, which has no resource of its own:

```ts [infra/load-balancer.ts]
export const partnerApi = new ElasticLoadBalancingV2Listener("partner-api", {
  config: {
    LoadBalancerArn: shop.outputRef("LoadBalancerArn"),
    Protocol: "HTTPS",
    Port: 8443,
    Certificates: [
      {
        CertificateArn:
          "arn:aws:acm:eu-west-1:123456789012:certificate/12345678-1234-1234-1234-123456789012",
      },
    ],
    DefaultActions: [
      { Type: "forward", TargetGroupArn: web.outputRef("TargetGroupArn") },
    ],
    MutualAuthentication: {
      Mode: "verify",
      TrustStoreArn: partners.outputRef("TrustStoreArn"), // [!code highlight]
    },
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. Up to 32 letters, digits and hyphens. Can't change |
| `CaCertificatesBundleS3Bucket`, `CaCertificatesBundleS3Key` | Required. The PEM file with the CA certificates |
| `CaCertificatesBundleS3ObjectVersion` | The version of the file. Without it, AWS takes the current one |
| `Tags` | Tags as an object. Deploy removes a tag that isn't in your code |

- **New CA certificates** – Upload them under another key or version, and change the parameter. Deploy replaces the whole set in the trust store. **If you overwrite the file and change no parameter, deploy doesn't notice it**, and the trust store keeps the old certificates. Clients whose CA is missing from the new file can no longer connect.
- **Changes outside Notation** – Deploy can't see which file AWS copied, or whether someone replaced the certificates.
- **Destroy** – This deletes the CA certificates and the revocation lists in the trust store, but not the files in S3. AWS refuses it while a listener uses the trust store, also a listener of another account.
- **Existing names** – Deploy refuses a name that the account already has. If a deploy stops while AWS creates the trust store, the next one can refuse the one that it finds. Delete it if it is yours, then deploy again. If someone else creates it at the same moment, deploy could take it over.

### Revoked certificates

A revocation list names client certificates that their CA has withdrawn. This one is a PEM file in S3 too:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingV2TrustStoreRevocation } from "@notation/aws/resources/elastic-load-balancing-v2";

export const revoked = new ElasticLoadBalancingV2TrustStoreRevocation("revoked-2027-01", {
  config: {
    TrustStoreArn: partners.outputRef("TrustStoreArn"),
    S3Bucket: "shop-certificates",
    S3Key: "partners-revoked-2027-01.crl",
  },
});
```

`S3ObjectVersion` and `RevocationType`, which is `"CRL"`, are optional.

- **New lists** – No parameter can change. Declare the new list with another ID and deploy, then remove the old one. If you overwrite the file, AWS keeps the old list.
- **Destroy** – **The listener accepts the certificates of the list again**, unless another list has them.
- **Interrupted deploys** – AWS gives each list a new ID. If a deploy stops while AWS adds the list, the trust store can have a list that Notation doesn't know. Find it with `aws elbv2 describe-trust-store-revocations` and remove it.

## Permissions

Deploy needs these permissions of `elasticloadbalancing`.

- **All but the certificate, the target and the revocation list** – `DescribeTags`, `AddTags` and `RemoveTags`.
- **Load balancer** – `CreateLoadBalancer`, `DescribeLoadBalancers`, `DescribeLoadBalancerAttributes`, `ModifyLoadBalancerAttributes`, `SetSubnets`, `SetSecurityGroups`, `SetIpAddressType`, `ModifyIpPools` and `DeleteLoadBalancer`.
- **Target group** – `CreateTargetGroup`, `DescribeTargetGroups`, `DescribeTargetGroupAttributes`, `ModifyTargetGroup`, `ModifyTargetGroupAttributes` and `DeleteTargetGroup`.
- **Listener** – `CreateListener`, `DescribeListeners`, `DescribeListenerAttributes`, `ModifyListener`, `ModifyListenerAttributes` and `DeleteListener`.
- **Rule** – `CreateRule`, `DescribeRules`, `ModifyRule`, `SetRulePriorities` and `DeleteRule`.
- **Certificate** – `AddListenerCertificates`, `DescribeListenerCertificates` and `RemoveListenerCertificates`.
- **Target** – `RegisterTargets`, `DescribeTargetHealth` and `DeregisterTargets`.
- **Trust store** – `CreateTrustStore`, `DescribeTrustStores`, `ModifyTrustStore` and `DeleteTrustStore`.
- **Revocation list** – `AddTrustStoreRevocations`, `DescribeTrustStoreRevocations` and `RemoveTrustStoreRevocations`.
