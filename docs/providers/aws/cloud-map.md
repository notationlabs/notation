# AWS Cloud Map

AWS Cloud Map lets the parts of an application find each other by name. An instance is one address, such as an IP address and a port. A service groups the instances that do the same job, and a namespace groups the services. Clients ask for a service by name, through DNS or through the API of Cloud Map, and get the addresses of its instances.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still update and destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CloudMapPrivateDnsNamespace`](#namespaces) | A namespace with DNS names inside a VPC | **Untested** |
| [`CloudMapPublicDnsNamespace`](#namespaces) | A namespace with public DNS names | **Untested** |
| [`CloudMapHttpNamespace`](#namespaces) | A namespace without DNS names | **Untested** |
| [`CloudMapService`](#service) | A service, its DNS records and its health check | **Untested** |
| [`CloudMapInstance`](#instance) | An address that clients of a service find | **Untested** |

Cloud Map is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-servicediscovery")
```

Import the classes from the path of the service, `@notation/aws/resources/servicediscovery`.

## Namespaces

This namespace gives its services names that end in `shop.internal`, which work inside one VPC:

```ts [infra/discovery.ts]
import { CloudMapPrivateDnsNamespace } from "@notation/aws/resources/servicediscovery";

export const internal = new CloudMapPrivateDnsNamespace("internal", {
  config: {
    Name: "shop.internal",
    Vpc: "vpc-0123456789abcdef0",
    Description: "Services of the shop",
  },
});
```

The class decides how clients find the services:

| Class | Clients use | Cloud Map creates |
| :--- | :--- | :--- |
| `CloudMapPrivateDnsNamespace` | DNS inside the VPC, or the API | A private hosted zone in Route 53 |
| `CloudMapPublicDnsNamespace` | Public DNS, or the API | A public hosted zone in Route 53 |
| `CloudMapHttpNamespace` | Only the API | No hosted zone |

**A hosted zone costs money each month.** Its ID is `internal.outputRef("HostedZoneId")`. For a public namespace, use a domain that you have registered, and point the domain at the name servers of the hosted zone. Until then, its names don't work.

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. The domain, such as `shop.internal`. An HTTP namespace takes any name without spaces. Can't change |
| `Vpc` | Required for a private DNS namespace, which is the only one that has it. Can't change |
| `Description` | Up to 1024 characters |
| `Properties` | For a DNS namespace, `{ DnsProperties: { SOA: { TTL: 60 } } }` sets how many seconds resolvers remember that a name doesn't exist |
| `Tags` | Tags as an object. Deploy removes a tag that isn't in your code |

- **Destroy** – Cloud Map deletes a namespace only when it has no services, also none that Notation didn't create. **With a DNS namespace, it deletes the hosted zone too.** If you create a public namespace again, it gets other name servers, so the domain has to point at those.
- **Existing names** – Deploy fails if Cloud Map says that the name is taken, and never takes the namespace over. If a deploy stops while Cloud Map creates the namespace, the next one can refuse it. Delete the namespace if it is yours and has no services, then deploy again.
- **Removing the TTL** – Deploy refuses this, because Notation can't reset it. Set the value that you want instead.
- **Changes outside Notation** – Deploy can't see whether the VPC differs from your code.

## Service

Clients find this service as `api.shop.internal`. Each of its instances gets an A record, which resolvers keep for 10 seconds:

```ts [infra/discovery.ts]
import { CloudMapService } from "@notation/aws/resources/servicediscovery";

export const api = new CloudMapService("api", {
  config: {
    Name: "api",
    NamespaceId: internal.outputRef("Id"),
    DnsConfig: {
      RoutingPolicy: "MULTIVALUE",
      DnsRecords: [{ Type: "A", TTL: 10 }],
    },
    HealthCheckCustomConfig: {},
  },
});
```

These parameters are fixed when Cloud Map creates the service:

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. Unique in the namespace |
| `NamespaceId` | Required. The ID of the namespace |
| `HealthCheckCustomConfig` | `{}` if your own code reports the health of each instance, with `UpdateInstanceCustomHealthStatus` |
| `Type` | `"HTTP"` if only the API finds the service, in a DNS namespace |

Deploy can change these in place:

| Parameter | Description |
| :--- | :--- |
| `DnsConfig` | The `DnsRecords` of each instance, each with a `Type` of `"A"`, `"AAAA"`, `"SRV"` or `"CNAME"` and a `TTL` in seconds. Only the `TTL` can change. `RoutingPolicy` is `"MULTIVALUE"`, which answers with up to eight healthy instances, or `"WEIGHTED"`, which answers with one. A CNAME record needs `"WEIGHTED"` |
| `HealthCheckConfig` | A Route 53 health check for each instance, with its `Type`, `ResourcePath` and `FailureThreshold` |
| `Description` | Up to 1024 characters |
| `Attributes` | Up to 30 attributes of the service, as an object |
| `Tags` | Tags as an object. Deploy removes a tag that isn't in your code |

- **HTTP namespaces** – Cloud Map can change only the tags and attributes of their services. It refuses a change of `Description` or `HealthCheckConfig`.
- **DNS records** – Deploy refuses to add, remove or change the types of the records, or the routing policy. Declare another service, move the instances, then remove the old one.
- **Health checks** – **Each instance gets its own Route 53 health check, which costs money.** They reach only public addresses, so Cloud Map refuses them in a private DNS namespace. You can remove `HealthCheckConfig`, and Cloud Map then deletes the checks. To change its `Type`, remove it and deploy first.
- **Attributes** – If your code sets `Attributes`, deploy removes all others. If it leaves them out, deploy leaves the attributes as they are. Anyone who may read the service can read them, so **never put a secret there**.
- **Destroy** – This deletes the service and its attributes. Cloud Map refuses it while the service has instances, also those that Notation didn't register, such as the tasks of an ECS service.
- **Existing names** – Deploy refuses a name that the namespace already has. If a deploy stops while Cloud Map creates the service, delete the service if it is yours and has no instances, then deploy again.

## Instance

This registers an address of the service:

```ts [infra/discovery.ts]
import { CloudMapInstance } from "@notation/aws/resources/servicediscovery";

export const apiServer = new CloudMapInstance("api-server", {
  config: {
    ServiceId: api.outputRef("Id"),
    InstanceId: "api-1",
    Attributes: {
      AWS_INSTANCE_IPV4: "10.0.1.15",
      AWS_INSTANCE_PORT: "8080",
      version: "2027-01",
    },
  },
});
```

`ServiceId` and `InstanceId` can't change. `Attributes` can. Cloud Map gives a meaning to those that start with `AWS_`, and the records of the service decide which ones it needs:

| Attribute | Description |
| :--- | :--- |
| `AWS_INSTANCE_IPV4`, `AWS_INSTANCE_IPV6` | The address, for an A, AAAA or SRV record |
| `AWS_INSTANCE_PORT` | The port, for an SRV record or a Route 53 health check |
| `AWS_INSTANCE_CNAME` | The domain name, for a CNAME record |
| `AWS_ALIAS_DNS_NAME` | The DNS name of a load balancer. It needs `"WEIGHTED"` routing and an A or AAAA record |
| `AWS_EC2_INSTANCE_ID` | The ID of an EC2 instance, in an HTTP namespace. Cloud Map looks up its address |
| `AWS_INIT_HEALTH_STATUS` | `"HEALTHY"` or `"UNHEALTHY"`, the first state of an instance with a custom health check |

**Attributes are public to everyone who can find the service, so never put a secret there.** The state and plans have them as plain text too. In a public DNS namespace, anyone can see the addresses, and the instance ID of an SRV record.

- **Updates** – Deploy registers the instance again with all attributes of your code. AWS doesn't document whether Cloud Map then removes the attributes that the request leaves out. If each deploy still plans the same change, deregister the instance and deploy again. AWS doesn't document either whether an update resets a custom health status, so check the status after an update.
- **Health** – Deploy doesn't wait until the instance is healthy. It doesn't compare the health status, which your code reports.
- **Swapping an instance** – Declare the new one with another ID, deploy, then remove the old one.
- **Destroy** – Cloud Map deletes the DNS records and the health check of the instance. The server itself keeps running. Resolvers can return its address until the TTL of the record has passed.
- **Registered instances** – Deploy refuses an `InstanceId` that the service already has. If someone else registers it at the same moment, deploy overwrites it. If a deploy stops halfway, the next one can refuse the instance that it finds. If nothing else manages it, deregister it and deploy again.

**Let ECS register its own tasks.** Give the service to ECS, and don't declare an instance for a task.

## Operations that take time

Cloud Map makes most changes of namespaces and instances in the background. Deploy waits until each one has finished, and shows the error of Cloud Map if it fails. If a deploy stops while it waits, Cloud Map still finishes the change.

Notation doesn't support a namespace that another account shares with yours. Deploy refuses an ARN as `NamespaceId` or `ServiceId`.

## Permissions

Deploy needs these permissions of `servicediscovery`. All of them but the instance also need `ListTagsForResource`, `TagResource` and `UntagResource`. All of them but the service also need `GetOperation`.

- **Namespaces** – `GetNamespace` and `DeleteNamespace`, and the two calls of the class: `CreatePrivateDnsNamespace` and `UpdatePrivateDnsNamespace`, `CreatePublicDnsNamespace` and `UpdatePublicDnsNamespace`, or `CreateHttpNamespace` and `UpdateHttpNamespace`.
- **Service** – `CreateService`, `GetService`, `UpdateService`, `DeleteService`, `GetServiceAttributes`, `UpdateServiceAttributes` and `DeleteServiceAttributes`.
- **Instance** – `RegisterInstance`, `GetInstance` and `DeregisterInstance`.

Cloud Map also uses other services with the permissions of the deploy:

- **DNS namespaces** – `route53:CreateHostedZone`, and other permissions of Route 53 to change and delete the hosted zone. A private one also needs `ec2:DescribeVpcs`.
- **Services and instances with DNS records** – Permission to change the records of the hosted zone in Route 53.
- **Instances** – `route53:GetHealthCheck`, `route53:CreateHealthCheck`, `route53:UpdateHealthCheck` and `route53:DeleteHealthCheck` for health checks, and `ec2:DescribeInstances` for `AWS_EC2_INSTANCE_ID`.
