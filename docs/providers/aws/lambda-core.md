# AWS Lambda Core

Lambda Core has the parts of AWS Lambda that several functions can share: runtimes that you build yourself, and connections to a VPC. For functions, see [AWS Lambda](./lambda.md).

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`LambdaCoreRuntime`](#runtime) | A runtime of your own | **Untested** |
| [`LambdaCoreRuntimeVersion`](#runtime-version) | A container image of a runtime | **Untested** |
| [`LambdaCoreRuntimeAlias`](#runtime-alias) | The version that functions use | **Untested** |
| [`LambdaCoreNetworkConnector`](#network-connector) | A connection to the subnets of a VPC | **Untested** |

Lambda Core is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-lambda-core")
```

Import the classes from `@notation/aws/resources/lambda-core`. ## Runtime

A runtime is a name that holds versions and aliases:

```ts [infra/runtime.ts]
import { LambdaCoreRuntime } from "@notation/aws/resources/lambda-core";

export const node = new LambdaCoreRuntime("runtime:node", {
  config: {
    Name: "shop-node",
    Description: "Node.js with the fonts of the shop",
  },
});
```

`ReleaseLifecycle` can announce when the runtime is deprecated, and from when Lambda blocks new functions or updates. Set `ReleaseState` in it, because Lambda otherwise chooses one and each deploy would plan to remove it. Lambda reports `"DEPRECATED"` from the `DeprecationDate`, so change `ReleaseState` in your code on that day too.

## Runtime version

A version is a container image in Amazon ECR:

```ts [infra/runtime.ts]
import { LambdaCoreRuntimeVersion } from "@notation/aws/resources/lambda-core";

export const node1 = new LambdaCoreRuntimeVersion("runtime:node:1", {
  config: {
    RuntimeName: node.outputRef("Name"),
    Name: "1",
    ImageUri: "123456789012.dkr.ecr.eu-west-1.amazonaws.com/shop-node:1",
    ReleaseNotes: "First version",
  },
});
```

The policy of the repository must let Lambda read the image. Lambda keeps the image that the tag had when you created the version, so **keep that image in ECR**. Without it, functions that use the version can stop working within 24 hours.

Only `ReleaseNotes` can change. For another image, declare another version.

## Runtime alias

Functions use a runtime through an alias, which points to a version:

```ts [infra/runtime.ts]
import { LambdaCoreRuntimeAlias } from "@notation/aws/resources/lambda-core";

export const live = new LambdaCoreRuntimeAlias("runtime:node:live", {
  config: {
    RuntimeName: node.outputRef("Name"),
    Name: "live",
    RuntimeVersion: node1.outputRef("Name"),
    Description: "The version for production",
  },
});
```

When you point the alias to another version, functions that update their runtime automatically use it from their next cold start. The new version must support the same architectures. An alias without `ReleaseLifecycle` has that of its runtime. The output `Arn` is the ARN of the alias.

### Deletion

**Lambda doesn't check whether functions still use what you delete.** A function can then fail at its next cold start.

Lambda deletes a runtime, version or alias 30 days after you destroy it, and deploy doesn't wait for that. Until then you can restore it with `RestoreRuntime` of the Lambda Core API, and its name is taken. Deploy can't create the same name again, so use another one or restore it first.

## Network connector

A network connector lets functions and MicroVMs reach a VPC:

```ts [infra/network.ts]
import { LambdaCoreNetworkConnector } from "@notation/aws/resources/lambda-core";

export const database = new LambdaCoreNetworkConnector("network:database", {
  config: {
    Name: "shop-database",
    Configuration: {
      VpcEgressConfiguration: {
        SubnetIds: ["subnet-0a1b2c3d4e5f60718"],
        SecurityGroupIds: ["sg-0a1b2c3d4e5f60718"],
        NetworkProtocol: "IPv4",
        AssociatedComputeResourceTypes: ["WebFunction"],
      },
    },
    OperatorRole: "arn:aws:iam::123456789012:role/lambda-network",
  },
});
```

Lambda assumes `OperatorRole` to manage network interfaces in the subnets. Deploy waits until the connector is active, which can take 10 minutes. MicroVMs can take the output `Arn`, which selects the latest version. A function needs the ARN of a version, which the Lambda Core API returns as `LatestVersionArn`.

**Each change of the configuration makes a new version, and the old versions keep their network interfaces.** They can block the deletion of the old subnets and security groups. Destroy removes the connector with all its versions, so detach it from functions first.

## Permissions

Deploy needs the permissions of `lambda` to create, get, update and delete each resource, such as `CreateRuntime`, `GetRuntime`, `UpdateRuntime` and `DeleteRuntime`. A version also needs `ecr:BatchGetImage` and `ecr:GetDownloadUrlForLayer` on the repository. A connector with `OperatorRole` needs `iam:PassRole` for the role.

Notation doesn't manage the tags of these resources.
