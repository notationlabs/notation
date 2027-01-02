# Amazon DynamoDB Accelerator

Amazon DynamoDB Accelerator (DAX) is a cache for [DynamoDB](./dynamodb.md) tables. These resources manage two things that a DAX cluster needs.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`DAXSubnetGroup`](#subnet-group) | The subnets that a cluster can use | **Untested** |
| [`DAXParameterGroup`](#parameter-group) | A named set of cache settings | **Untested** |

DAX is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-dax")
```

Notation doesn't manage DAX clusters. Create them outside Notation.

Import the classes from the path of the service, `@notation/aws/resources/dax`. Names are in lowercase and can't change, and deploy refuses to take over an existing group. DAX refuses to delete a group that a cluster uses.

## Subnet group

The subnets must belong to the same VPC:

```ts [infra/cache.ts]
import { deployment } from "@notation/core";
import { DAXSubnetGroup } from "@notation/aws/resources/dax";

const { app, stage } = deployment();

export const subnets = new DAXSubnetGroup("dax:subnets", {
  config: {
    SubnetGroupName: `${app}-${stage}`,
    Description: "Private subnets",
    SubnetIds: ["subnet-0a1b2c3d4e5f60001", "subnet-0a1b2c3d4e5f60002"],
  },
});
```

Deploy updates the subnets when your code changes, but it doesn't notice if someone changes them in AWS.

## Parameter group

```ts [infra/cache.ts]
import { DAXParameterGroup } from "@notation/aws/resources/dax";

export const settings = new DAXParameterGroup("dax:settings", {
  config: {
    ParameterGroupName: `${app}-${stage}`,
    Description: "Cache settings of the shop",
  },
});
```

**Notation creates the group with the default settings of DAX and can't change them.** Set how long DAX keeps items and queries in the DAX console or with the AWS CLI. Deploy leaves the values that you set there. A delete loses them.

The description can't change either.

## Permissions

| Resource | Permissions |
| :--- | :--- |
| Subnet group | `dax:CreateSubnetGroup`, `dax:DescribeSubnetGroups`, `dax:UpdateSubnetGroup`, `dax:DeleteSubnetGroup` |
| Parameter group | `dax:CreateParameterGroup`, `dax:DescribeParameterGroups`, `dax:DeleteParameterGroup` |
