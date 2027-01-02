# Classic Load Balancer

A Classic Load Balancer is the previous generation of AWS load balancers. It sends the traffic of each of its ports, called listeners, to EC2 instances that you register with it. For a new application, use an [Application or Network Load Balancer](./elastic-load-balancing-v2.md) instead.

> **These resources are Untested.** They only follow AWS's documentation, because a test would need a load balancer, which costs money. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still update and destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ElasticLoadBalancingLoadBalancer`](#load-balancer) | A load balancer, its listeners, its network and its health check | **Untested** |
| [`ElasticLoadBalancingInstanceRegistration`](#instances) | An EC2 instance that gets traffic | **Untested** |
| [`ElasticLoadBalancingListener`](#listener) | One more port, with its policies | **Untested** |
| [`ElasticLoadBalancingPolicy`](#policy) | A named policy of a load balancer | **Untested** |
| [`ElasticLoadBalancingBackendServerPolicies`](#server-policies) | The policies that are enabled on a port of the servers | **Untested** |

Classic Load Balancing is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-elastic-load-balancing")
```

Import the classes from the path of the service, `@notation/aws/resources/elastic-load-balancing`.

## Load balancer

This load balancer takes HTTP requests on port 80, sends them to port 8080 of the instances, and asks each instance for `/health` every 15 seconds:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingLoadBalancer } from "@notation/aws/resources/elastic-load-balancing";

export const web = new ElasticLoadBalancingLoadBalancer("web", {
  config: {
    LoadBalancerName: "shop-web",
    Subnets: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
    SecurityGroups: ["sg-0123456789abcdef0"],
    Listeners: [
      {
        Protocol: "HTTP",
        LoadBalancerPort: 80,
        InstanceProtocol: "HTTP",
        InstancePort: 8080,
      },
    ],
    HealthCheck: {
      Target: "HTTP:8080/health",
      Interval: 15,
      Timeout: 5,
      UnhealthyThreshold: 2,
      HealthyThreshold: 3,
    },
    LoadBalancerAttributes: {
      ConnectionDraining: { Enabled: true, Timeout: 60 },
    },
  },
});
```

**A load balancer costs money for as long as it exists.** Point a DNS record at `web.outputRef("DNSName")`. An alias record in Route 53 also needs `CanonicalHostedZoneNameID`.

| Parameter | Description |
| :--- | :--- |
| `LoadBalancerName` | Required. Up to 32 letters, digits and hyphens, unique in the account and Region. Can't change |
| `Scheme` | `"internet-facing"` or `"internal"`. Can't change. Defaults to `"internet-facing"` |
| `Listeners` | Required. At least one port. See [Ports of the load balancer](#ports-of-the-load-balancer) |
| `Subnets` | The subnets, with one for each Availability Zone. Set either this or `AvailabilityZones` |
| `AvailabilityZones` | The zones of the default VPC |
| `SecurityGroups` | The security groups |
| `HealthCheck` | How AWS checks the instances. Set all five values |
| `LoadBalancerAttributes` | `CrossZoneLoadBalancing`, `AccessLog`, `ConnectionDraining`, `ConnectionSettings` and `AdditionalAttributes` |
| `Tags` | Tags as an object. Deploy removes a tag that isn't in your code |

**Destroying a load balancer deletes its listeners and policies, and its DNS name stops working.** A load balancer with the same name gets another DNS name. The instances keep running.

- **Attributes** – Deploy manages only the attributes that you set, and leaves every other one as it is.
- **Removing a parameter** – Deploy refuses to remove `SecurityGroups`, `HealthCheck` or an attribute once your code sets it, because Notation can't reset it. Set the value that you want instead.
- **Subnets** – Deploy attaches the new subnets before it detaches the old ones. A load balancer can have only one subnet in each zone, so AWS refuses to swap two subnets of the same zone in one deploy. Remove the old one and deploy, then add the new one and deploy again. Keep a subnet in another zone in the meantime.
- **Deleting subnets and security groups** – Deploy deletes the load balancer before the subnets and security groups that it uses. AWS can hold on to them for a few minutes, so a delete of them can fail. Run it again later.

### Ports of the load balancer

`Listeners` has the ports that this resource manages, each with the protocol and port of the clients and of the servers. An `"HTTPS"` or `"SSL"` listener also needs `SSLCertificateId`, the ARN of a certificate in ACM or IAM. **Deploy leaves the listeners on all other ports as they are**, such as those of an [`ElasticLoadBalancingListener`](#listener).

- **Adding and removing** – Deploy creates the listeners that you add. When you remove one, deploy deletes it, and the traffic on its port stops.
- **Certificates** – Deploy changes the certificate of a listener in place.
- **Protocols and server ports** – AWS can't change them, so deploy refuses that. Use another port. If the traffic on the port may stop, remove the listener and deploy, then add the new one and deploy again.
- **Ports in use** – If you add a port that already has a listener with the same settings, deploy takes that listener over. It refuses a listener with other settings, such as another certificate.

### Names that are taken

Deploy refuses a name that the account already has in the Region. If a deploy stops while AWS creates the load balancer, the next one can refuse the load balancer that it finds. It costs money until you delete it. Check that it is yours and has no traffic, delete it, then deploy again.

If AWS creates the load balancer but refuses its health check or its attributes, deploy deletes it again, so that you can correct the value.

## Instances

This sends traffic to an EC2 instance:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingInstanceRegistration } from "@notation/aws/resources/elastic-load-balancing";

export const webServer = new ElasticLoadBalancingInstanceRegistration("web-server", {
  config: {
    LoadBalancerName: web.outputRef("LoadBalancerName"),
    InstanceId: "i-0123456789abcdef0",
  },
});
```

The instance must run in the VPC of the load balancer. Neither parameter can change. To swap an instance, declare the new one with another ID, deploy, then remove the old one.

- **Health** – Deploy doesn't wait until the instance passes its health check. Check that the new instance is healthy before you remove the old one.
- **Destroy** – AWS sends no new requests to the instance. Deploy then waits until the instance has finished its open requests, which connection draining allows for up to an hour. The instance keeps running.
- **Registered instances** – Deploy refuses an instance that is already registered, such as by an Auto Scaling group, or by a deploy that stopped halfway. If nothing else manages it, deregister it and deploy again. If someone else registers it at the same moment, deploy takes the registration over.

## Listener

A listener can also be a resource of its own, which lets you enable policies on it. This one takes HTTPS requests, and uses the policy `sticky` from the [next section](#policy):

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingListener } from "@notation/aws/resources/elastic-load-balancing";

export const https = new ElasticLoadBalancingListener("https", {
  config: {
    LoadBalancerName: web.outputRef("LoadBalancerName"),
    LoadBalancerPort: 443,
    Protocol: "HTTPS",
    InstanceProtocol: "HTTP",
    InstancePort: 8080,
    SSLCertificateId:
      "arn:aws:acm:eu-west-1:123456789012:certificate/12345678-1234-1234-1234-123456789012",
    PolicyNames: [sticky.outputRef("PolicyName")],
  },
});
```

**Don't put the same port in the `Listeners` of the load balancer**, because both resources would then manage it.

| Parameter | Description |
| :--- | :--- |
| `LoadBalancerName`, `LoadBalancerPort` | Required. The load balancer, and the port that clients connect to. Can't change |
| `Protocol` | Required. `"HTTP"`, `"HTTPS"`, `"TCP"` or `"SSL"`. Can't change |
| `InstanceProtocol`, `InstancePort` | The protocol and port of the servers. `InstancePort` is required. Can't change |
| `SSLCertificateId` | The ARN of the certificate, for `"HTTPS"` and `"SSL"` |
| `PolicyNames` | All policies of the listener |

- **Policies** – Deploy disables every policy that isn't in `PolicyNames`. To disable all of them, set it to `[]`. Deploy refuses to remove `PolicyNames` once it is set. If your code never sets it, deploy leaves the policies as they are.
- **Ports in use** – Deploy refuses a port that already has a listener. If someone else creates one with the same settings at the same moment, deploy takes it over. If a deploy stops while it creates the listener, delete that listener if it is yours, then deploy again.
- **Changes outside Notation** – Deploy can't see whether the protocols or the server port differ from your code.
- **Destroy** – The traffic on the port stops.

## Policy

A policy holds settings for a listener or for the servers, such as which TLS versions they accept. This one keeps a visitor on the same server for an hour:

```ts [infra/load-balancer.ts]
import { ElasticLoadBalancingPolicy } from "@notation/aws/resources/elastic-load-balancing";

export const sticky = new ElasticLoadBalancingPolicy("sticky", {
  config: {
    LoadBalancerName: web.outputRef("LoadBalancerName"),
    PolicyName: "shop-sticky-1h",
    PolicyTypeName: "LBCookieStickinessPolicyType",
    PolicyAttributes: [
      { AttributeName: "CookieExpirationPeriod", AttributeValue: "3600" },
    ],
  },
});
```

**The policy has no effect until you enable it.** Enable it with the `PolicyNames` of a [listener](#listener), or on a [server port](#server-policies).

| Parameter | Description |
| :--- | :--- |
| `LoadBalancerName` | Required. The load balancer that has the policy |
| `PolicyName` | Required. Unique in the load balancer |
| `PolicyTypeName` | Required. `aws elb describe-load-balancer-policy-types` lists the types and their attributes |
| `PolicyAttributes` | The settings, each with an `AttributeName` and an `AttributeValue` |

- **Nothing can change.** Deploy refuses a change of any parameter. Declare a new policy with another ID and name, enable it instead of the old one, then remove the old one.
- **Existing names** – Deploy fails if the load balancer already has a policy with this name.
- **Destroy** – AWS refuses to delete a policy that is enabled.

Deploy only checks that the policy still exists. It can't see whether its attributes differ from your code.

## Server policies

Some policies apply to the connection between the load balancer and the servers. This one adds a Proxy Protocol header to each connection to port 9000, which tells the server the address of the client:

```ts [infra/load-balancer.ts]
import {
  ElasticLoadBalancingBackendServerPolicies,
  ElasticLoadBalancingPolicy,
} from "@notation/aws/resources/elastic-load-balancing";

const proxyProtocol = new ElasticLoadBalancingPolicy("proxy-protocol", {
  config: {
    LoadBalancerName: web.outputRef("LoadBalancerName"),
    PolicyName: "shop-proxy-protocol",
    PolicyTypeName: "ProxyProtocolPolicyType",
    PolicyAttributes: [
      { AttributeName: "ProxyProtocol", AttributeValue: "true" },
    ],
  },
});

export const serverPolicies = new ElasticLoadBalancingBackendServerPolicies(
  "server-policies",
  {
    config: {
      LoadBalancerName: web.outputRef("LoadBalancerName"),
      InstancePort: 9000,
      PolicyNames: [proxyProtocol.outputRef("PolicyName")],
    },
  },
);
```

A listener of the load balancer must send its traffic to `InstancePort`. `PolicyNames` lists all policies of the port, so deploy disables every other one. `LoadBalancerName` and `InstancePort` can't change.

- **Existing policies** – Deploy refuses a port that already has policies. If someone else enables some at the same moment, deploy overwrites them.
- **Destroy** – Deploy disables all policies of the port. **With a policy that authenticates the servers, the load balancer then stops checking their certificates.** A server that expects the Proxy Protocol header can fail without it.

## Permissions

Deploy needs these permissions of `elasticloadbalancing`. All of them but the policy also need `DescribeLoadBalancers`.

- **Load balancer** – `CreateLoadBalancer`, `DeleteLoadBalancer`, `CreateLoadBalancerListeners`, `DeleteLoadBalancerListeners`, `SetLoadBalancerListenerSSLCertificate`, `ConfigureHealthCheck`, `DescribeLoadBalancerAttributes`, `ModifyLoadBalancerAttributes`, `ApplySecurityGroupsToLoadBalancer`, `DescribeTags`, `AddTags` and `RemoveTags`. Also `AttachLoadBalancerToSubnets` and `DetachLoadBalancerFromSubnets`, or `EnableAvailabilityZonesForLoadBalancer` and `DisableAvailabilityZonesForLoadBalancer`.
- **Instance** – `RegisterInstancesWithLoadBalancer`, `DescribeInstanceHealth` and `DeregisterInstancesFromLoadBalancer`.
- **Listener** – `CreateLoadBalancerListeners`, `SetLoadBalancerListenerSSLCertificate`, `SetLoadBalancerPoliciesOfListener` and `DeleteLoadBalancerListeners`.
- **Policy** – `CreateLoadBalancerPolicy`, `DescribeLoadBalancerPolicies` and `DeleteLoadBalancerPolicy`.
- **Server policies** – `SetLoadBalancerPoliciesForBackendServer`.
