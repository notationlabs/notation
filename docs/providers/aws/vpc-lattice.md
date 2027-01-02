# Amazon VPC Lattice

VPC Lattice connects services in different VPCs and accounts. Services join a service network, and the clients in an associated VPC can then call them.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                         | Manages                                       | Status       |
| :---------------------------------------------------------------------------- | :-------------------------------------------- | :----------- |
| [`VPCLatticeServiceNetworkServiceAssociation`](#service-and-vpc-associations) | A service in a service network                | **Untested** |
| [`VPCLatticeServiceNetworkVpcAssociation`](#service-and-vpc-associations)     | A VPC whose clients can use a service network | **Untested** |
| [`VPCLatticeServiceNetworkResourceAssociation`](#resource-association)        | A resource configuration in a service network | **Untested** |
| [`VPCLatticeAccessLogSubscription`](#access-logs)                             | Where VPC Lattice sends access logs           | **Untested** |

Amazon VPC Lattice is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-vpc-lattice")
```

Import the classes from the path of the service, `@notation/aws/resources/vpc-lattice`.

Notation doesn't manage service networks, services or resource configurations. Create them outside Notation and use their IDs in your code.

Deploy waits until AWS has made, changed or removed an association. What an association connects can't change, so to move one, declare a new association with another ID and remove the old one. `Tags` is an object, and deploy removes a tag that isn't in your code.

## Service and VPC associations

Clients in the VPC can call the service once both are in the service network:

```ts [infra/lattice.ts]
import {
  VPCLatticeServiceNetworkServiceAssociation,
  VPCLatticeServiceNetworkVpcAssociation,
} from "@notation/aws/resources/vpc-lattice";

const ServiceNetworkId = "sn-0123456789abcdef0";

export const orders = new VPCLatticeServiceNetworkServiceAssociation(
  "lattice:orders",
  { config: { ServiceNetworkId, ServiceId: "svc-0123456789abcdef0" } },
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

## Resource association

A resource configuration, such as one for a database, joins a service network in the same way:

```ts [infra/lattice.ts]
import { VPCLatticeServiceNetworkResourceAssociation } from "@notation/aws/resources/vpc-lattice";

export const database = new VPCLatticeServiceNetworkResourceAssociation(
  "lattice:database",
  {
    config: {
      ServiceNetworkId,
      ResourceConfigurationId: "rcfg-0123456789abcdef0",
    },
  },
);
```

`PrivateDnsEnabled` can't change. If you leave it out, AWS turns it on when the resource configuration has a custom domain.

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

Deploy needs the `vpc-lattice` permissions to create, get, update and delete each resource that you declare, such as `CreateAccessLogSubscription`, `GetAccessLogSubscription`, `UpdateAccessLogSubscription` and `DeleteAccessLogSubscription`. The associations of services and resources need no update permission. All of them need `ListTagsForResource`, `TagResource` and `UntagResource`.
