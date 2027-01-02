# Amazon VPC Lattice

VPC Lattice connects services in different VPCs and accounts. Services join a service network, and the clients in an associated VPC can then call them.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                         | Manages                                          | Status       |
| :---------------------------------------------------------------------------- | :----------------------------------------------- | :----------- |
| [`VPCLatticeServiceNetwork`](#service-network-and-service)                    | A network that services, resources and VPCs join | **Untested** |
| [`VPCLatticeService`](#service-network-and-service)                           | A service that clients call by its domain name   | **Untested** |
| [`VPCLatticeTargetGroup`](#target-group)                                      | A target group for a Lambda function             | **Untested** |
| [`VPCLatticeListener`](#listener-and-rules)                                   | The port and default action of a service         | **Untested** |
| [`VPCLatticeRule`](#listener-and-rules)                                       | Where a listener sends matching requests         | **Untested** |
| [`VPCLatticeServiceNetworkServiceAssociation`](#service-and-vpc-associations) | A service in a service network                   | **Untested** |
| [`VPCLatticeServiceNetworkVpcAssociation`](#service-and-vpc-associations)     | A VPC whose clients can use a service network    | **Untested** |
| [`VPCLatticeResourceGateway`](#resource-gateway-and-configuration)            | The entry point to resources in a VPC            | **Untested** |
| [`VPCLatticeResourceConfiguration`](#resource-gateway-and-configuration)      | A database, IP address or domain name to share   | **Untested** |
| [`VPCLatticeServiceNetworkResourceAssociation`](#resource-association)        | A resource configuration in a service network    | **Untested** |
| [`VPCLatticeDomainVerification`](#domain-verification)                        | Proof that you own a domain                      | **Untested** |
| [`VPCLatticeAccessLogSubscription`](#access-logs)                             | Where VPC Lattice sends access logs              | **Untested** |

Amazon VPC Lattice is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-vpc-lattice")
```

Import the classes from the path of the service, `@notation/aws/resources/vpc-lattice`.

Notation doesn't manage the targets of a target group, auth policies or resource policies. These rules apply to all of the classes:

- **Most settings are fixed.** Deploy refuses a change of a name or of any other setting that isn't listed as changeable below. Declare a new resource with another ID instead, and remove the old one.
- **Deploy can't see changes of a fixed setting** that someone makes outside your code.
- **Some settings can't be removed.** AWS doesn't document how an update removes them, so deploy refuses it. Set another value instead.
- **Don't put a secret in a setting**, such as the header value that a rule matches. Notation saves it in its state as plain text.
- `Tags` is an object, and deploy removes a tag that isn't in your code.

Deploy waits until AWS has finished where AWS reports a status, such as for a service, a gateway or an association.

## Service network and service

```ts [infra/lattice.ts]
import {
  VPCLatticeService,
  VPCLatticeServiceNetwork,
} from "@notation/aws/resources/vpc-lattice";

export const network = new VPCLatticeServiceNetwork("lattice:shop", {
  config: { ServiceNetworkName: "shop", AuthType: "AWS_IAM" },
});

export const orders = new VPCLatticeService("lattice:orders", {
  config: { ServiceName: "orders", AuthType: "AWS_IAM" },
});
```

`AuthType` is required for a network, and is `"NONE"` by default for a service. With `"AWS_IAM"`, VPC Lattice checks the auth policy, which you attach outside Notation. With `"NONE"`, the policy stays attached but has no effect.

Only `AuthType` and `Tags` of a network can change. For a service, these settings can change too:

| Parameter                   | Description                                                                       |
| :-------------------------- | :-------------------------------------------------------------------------------- |
| `CertificateArn`            | An ACM certificate that covers `CustomDomainName`, for HTTPS. It can't be removed |
| `IdleTimeoutSeconds`        | 60 to 600. By default 60                                                          |
| `MaxRequestDurationSeconds` | 60 to 1800. By default 900                                                        |

For a `CustomDomainName`, point your DNS at the domain in the `DnsEntry` output.

**A delete takes more with it.** AWS deletes the listeners, rules, policies and access log subscriptions of a service, and the policies and access log subscriptions of a network. Both must have no associations first.

## Target group

Notation can only make a target group for a Lambda function:

```ts [infra/lattice.ts]
import { VPCLatticeTargetGroup } from "@notation/aws/resources/vpc-lattice";

export const ordersFunction = new VPCLatticeTargetGroup("lattice:orders-fn", {
  config: { TargetGroupName: "orders-fn", Type: "LAMBDA" },
});
```

- **Use only the type `"LAMBDA"`.** The other types need a port, a protocol and a VPC, and Notation leaves out the whole `config` of AWS with these settings, the health check and the version of the Lambda event.
- **Register the function outside Notation**, for example with `aws vpc-lattice register-targets`. A delete of the group removes its registrations, but not the function.
- Only `Tags` can change. AWS refuses to delete a group that a listener or a rule still uses.

For IP addresses, instances or a load balancer, create the group outside Notation and use its ID.

## Listener and rules

```ts [infra/lattice.ts]
import {
  VPCLatticeListener,
  VPCLatticeRule,
} from "@notation/aws/resources/vpc-lattice";

export const http = new VPCLatticeListener("lattice:orders-http", {
  config: {
    ServiceId: orders.outputRef("ServiceId"),
    ListenerName: "http",
    Protocol: "HTTP",
    DefaultAction: { fixedResponse: { statusCode: 404 } },
  },
});

export const ordersPath = new VPCLatticeRule("lattice:orders-path", {
  config: {
    ServiceId: orders.outputRef("ServiceId"),
    ListenerId: http.outputRef("ListenerId"),
    RuleName: "orders",
    Priority: 10,
    Match: { httpMatch: { pathMatch: { match: { prefix: "/orders" } } } },
    Action: {
      forward: {
        targetGroups: [
          { targetGroupIdentifier: ordersFunction.outputRef("TargetGroupId") },
        ],
      },
    },
  },
});
```

`DefaultAction` of a listener can change, and `Match`, `Priority` and `Action` of a rule. Each rule of a listener needs its own `Priority`, and lower numbers run first. Without a `Port`, HTTP uses 80 and HTTPS uses 443.

A `"TLS_PASSTHROUGH"` listener can't have rules. The service needs a custom domain, and the listener must forward to a target group for TCP.

**A delete of a listener also deletes all of its rules**, including rules that you made outside Notation.

## Service and VPC associations

Clients in the VPC can call the service once both are in the service network:

```ts [infra/lattice.ts]
import {
  VPCLatticeServiceNetworkServiceAssociation,
  VPCLatticeServiceNetworkVpcAssociation,
} from "@notation/aws/resources/vpc-lattice";

const ServiceNetworkId = network.outputRef("ServiceNetworkId");

export const ordersInShop = new VPCLatticeServiceNetworkServiceAssociation(
  "lattice:orders-in-shop",
  { config: { ServiceNetworkId, ServiceId: orders.outputRef("ServiceId") } },
);

export const shopVpc = new VPCLatticeServiceNetworkVpcAssociation(
  "lattice:shop-vpc",
  {
    config: {
      ServiceNetworkId,
      VpcId: "vpc-0123456789abcdef0",
      SecurityGroupIds: ["sg-0123456789abcdef0"],
      PrivateDnsEnabled: false,
      DnsOptions: {},
    },
  },
);
```

A VPC can be associated with one service network. `SecurityGroupIds`, `PrivateDnsEnabled` and `DnsOptions` are required, and deploy can change them:

- **Set at least one security group if you might change the association later.** AWS accepts `[]` on create, but an update needs one, and the last group can't be removed.
- `DnsOptions` takes `privateDnsPreference` and `privateDnsSpecifiedDomains`, or `{}` for the defaults of AWS. A change applies only to resource configurations that are connected afterwards.

## Resource gateway and configuration

A resource gateway lets clients of other VPCs reach a resource, such as a database. A resource configuration says which resource:

```ts [infra/lattice.ts]
import {
  VPCLatticeResourceConfiguration,
  VPCLatticeResourceGateway,
} from "@notation/aws/resources/vpc-lattice";

export const gateway = new VPCLatticeResourceGateway("lattice:gateway", {
  config: {
    ResourceGatewayName: "shop",
    VpcId: "vpc-0123456789abcdef0",
    SubnetIds: ["subnet-0123456789abcdef0"],
    SecurityGroupIds: ["sg-0123456789abcdef0"],
  },
});

export const databaseConfiguration = new VPCLatticeResourceConfiguration(
  "lattice:database-configuration",
  {
    config: {
      ResourceConfigurationName: "database",
      Type: "SINGLE",
      ResourceGatewayId: gateway.outputRef("ResourceGatewayId"),
      PortRanges: ["5432"],
      ResourceConfigurationDefinition: {
        dnsResource: {
          domainName: "db.example.com",
          ipAddressType: "IPV4",
        },
      },
    },
  },
);
```

- **Gateway:** `SecurityGroupIds` and `ResourceConfigDnsResolution` can change. **Change them in separate deploys**, because AWS needs separate requests. `SecurityGroupIds` can't be removed from your code.
- `ResourceConfigDnsResolution` is `"PUBLIC"` by default. Use `"IN_VPC"` for private domain names and for the type `"CIDR"`.
- **Configuration:** `PortRanges`, `ResourceConfigurationDefinition` and `AllowAssociationToShareableServiceNetwork` can change, but can't be removed.
- `ResourceConfigurationDefinition` has one of `dnsResource`, `ipResource`, `arnResource` and `cidrResource`. An `arnResource` must be a supported RDS database.
- For a group, declare a configuration of the type `"GROUP"`. Each `"CHILD"` names it in `ResourceConfigurationGroupId`, and uses the gateway of the group. **Remove the children before the group.** AWS doesn't document what happens to them if the group is deleted first.

## Resource association

A resource configuration, such as one for a database, joins a service network in the same way:

```ts [infra/lattice.ts]
import { VPCLatticeServiceNetworkResourceAssociation } from "@notation/aws/resources/vpc-lattice";

export const database = new VPCLatticeServiceNetworkResourceAssociation(
  "lattice:database",
  {
    config: {
      ServiceNetworkId,
      ResourceConfigurationId: databaseConfiguration.outputRef(
        "ResourceConfigurationId",
      ),
    },
  },
);
```

`PrivateDnsEnabled` can't change. If you leave it out, AWS turns it on when the resource configuration has a custom domain.

## Domain verification

A resource configuration can have a custom domain that you have verified:

```ts [infra/lattice.ts]
import { VPCLatticeDomainVerification } from "@notation/aws/resources/vpc-lattice";

export const domain = new VPCLatticeDomainVerification("lattice:domain", {
  config: { DomainName: "example.com" },
});
```

The `TxtMethodConfig` output has the `name` and `value` of a TXT record. Add it to the DNS zone of the domain and keep it there. **Deploy doesn't wait for the verification.** The `Status` output is from the last time that deploy read the resource, and is `"PENDING"`, `"VERIFIED"` or `"VERIFICATION_TIMED_OUT"`. A verified domain covers its subdomains too.

Pass the `DomainVerificationId` output to the resource configuration, together with `CustomDomainName`. Only `Tags` can change. After a delete, you have to verify the domain again.

## Access logs

A subscription sends the access logs of a service, service network or resource configuration to a log group, a Firehose stream or an S3 bucket:

```ts [infra/lattice.ts]
import { VPCLatticeAccessLogSubscription } from "@notation/aws/resources/vpc-lattice";

export const logs = new VPCLatticeAccessLogSubscription("lattice:logs", {
  config: {
    ResourceId: ServiceNetworkId,
    DestinationArn: "arn:aws:s3:::shop-lattice-logs",
    ServiceNetworkLogType: "SERVICE",
  },
});
```

Only `DestinationArn` and `Tags` can change. `ServiceNetworkLogType` is for a service network, and is `"SERVICE"` or `"RESOURCE"`. A delete stops new logs and keeps the ones that were delivered.

## Permissions

Deploy needs the `vpc-lattice` permissions to create, get, update and delete each resource that you declare, such as `CreateService`, `GetService`, `UpdateService` and `DeleteService`. All of them need `ListTagsForResource`, `TagResource` and `UntagResource`.

A domain verification needs `StartDomainVerification` instead of a create permission. Domain verifications, target groups, and the associations of services and resources need no update permission.
