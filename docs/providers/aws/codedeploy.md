# AWS CodeDeploy

AWS CodeDeploy moves new code to Lambda functions, ECS services and servers. These resources say where your code runs, how a deployment moves, and which of your own servers take part. Notation doesn't start deployments.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                     | Manages                                            | Status       |
| :-------------------------------------------------------- | :------------------------------------------------- | :----------- |
| [`CodeDeployDeploymentConfig`](#deployment-configuration) | A named set of rules for a deployment              | **Untested** |
| [`CodeDeployOnPremisesInstance`](#on-premises-instance)   | A server outside EC2 that CodeDeploy can deploy to | **Untested** |
| [`CodeDeployApplication`](#application)                   | A name that groups deployment groups               | **Untested** |
| [`CodeDeployDeploymentGroup`](#deployment-group)          | Where and how to deploy                            | **Untested** |

CodeDeploy is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-codedeploy")
```

## Application

Import the classes from the path of the service, `@notation/aws/resources/codedeploy`. An application is a name for everything that you deploy together:

```ts [infra/release.ts]
import { CodeDeployApplication } from "@notation/aws/resources/codedeploy";

export const shop = new CodeDeployApplication("shop", {
  config: { ApplicationName: "shop", ComputePlatform: "Server" },
});
```

`ComputePlatform` is `"Server"`, `"Lambda"` or `"ECS"`. Neither parameter can change.

**Destroying an application deletes its deployment groups and the history of its deployments**, also groups that Notation didn't create. The installed code stays on the servers.

## Deployment group

This group deploys to EC2 instances with the tag `app: shop`, and goes back to the last version when a deployment fails:

```ts [infra/release.ts]
import { CodeDeployDeploymentGroup } from "@notation/aws/resources/codedeploy";

export const servers = new CodeDeployDeploymentGroup("shop:servers", {
  config: {
    ApplicationName: shop.outputRef("ApplicationName"),
    DeploymentGroupName: "servers",
    ServiceRoleArn: "arn:aws:iam::123456789012:role/codedeploy",
    DeploymentConfigName: "CodeDeployDefault.OneAtATime",
    Ec2TagFilters: [{ Key: "app", Value: "shop", Type: "KEY_AND_VALUE" }],
    AutoRollbackConfiguration: {
      enabled: true,
      events: ["DEPLOYMENT_FAILURE"],
    },
  },
});
```

- The names of the application and the group can't change. Everything else can.
- Deploy refuses to remove most settings once they are set, because AWS doesn't document how. Set another value instead. You can remove `AutoScalingGroups`, and deploy then detaches them.
- Deploy compares each object or list as a whole. If AWS adds a value that your code leaves out, deploy updates the group every time. Add the value to your code.
- Deploy can't see a change of `AutoScalingGroups` outside Notation.
- Notation doesn't support `ec2TagSet` and `onPremisesTagSet`, which need several tags at once. An update doesn't send them.

**Destroying a deployment group deletes the history of its deployments.** The servers keep the installed code.

### Names and tags

Deploy finds an application and a deployment group by name. If someone renames one outside Notation, deploy no longer finds it and creates a new one. Deploy fails if a name already exists.

Notation doesn't manage the tags of an application or a deployment group.

## Deployment configuration

This configuration sends 10% of the traffic to a new version of a Lambda function, and the rest 5 minutes later:

```ts [infra/release.ts]
import { CodeDeployDeploymentConfig } from "@notation/aws/resources/codedeploy";

export const canary = new CodeDeployDeploymentConfig("canary", {
  config: {
    DeploymentConfigName: "shop-canary",
    ComputePlatform: "Lambda",
    TrafficRoutingConfig: {
      type: "TimeBasedCanary",
      timeBasedCanary: { canaryPercentage: 10, canaryInterval: 5 },
    },
  },
});
```

**AWS can't change a deployment configuration.** Deploy refuses a change of its parameters, so declare a new configuration with another ID and name, move your deployment groups to it, then remove the old one. Deploy fails if the name already exists. CodeDeploy refuses to delete a configuration that is in use.

Deploy only checks that the configuration still exists. It can't see whether its rules differ from your code.

## On-premises instance

This registers a server that signs in to AWS as an IAM user:

```ts [infra/servers.ts]
import { CodeDeployOnPremisesInstance } from "@notation/aws/resources/codedeploy";

export const warehouse = new CodeDeployOnPremisesInstance("warehouse", {
  config: {
    InstanceName: "warehouse-1",
    IamUserArn: "arn:aws:iam::123456789012:user/warehouse-1",
  },
});
```

Notation doesn't install the CodeDeploy agent or set up the credentials on the server. It doesn't manage the tags of the registration either. **CodeDeploy deploys to a server only if its tags match a deployment group**, so add them with `aws deploy add-tags-to-on-premises-instances`.

CodeDeploy can't change a registration, and deploy refuses a change of its parameters. Destroy stops further deployments to the server, and leaves the server, its agent, its tags and the IAM user as they are.

**Use a new `InstanceName` to register a server again.** CodeDeploy can keep the record of a registration that was removed. Deploy doesn't take over an existing record, so it can refuse a name that was used before.

Deploy notices when the registration was removed outside Notation, but not when its ARN differs from your code.

## Reference

### `CodeDeployDeploymentConfig`

| Parameter              | Description                                                                                                                                       |
| :--------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DeploymentConfigName` | Required. 1 to 100 letters, digits and `+=,.@_-`                                                                                                  |
| `ComputePlatform`      | `"Server"`, `"Lambda"` or `"ECS"`                                                                                                                 |
| `MinimumHealthyHosts`  | `type` is `"HOST_COUNT"` or `"FLEET_PERCENT"`, with its `value`                                                                                   |
| `TrafficRoutingConfig` | `type` is `"TimeBasedCanary"`, `"TimeBasedLinear"` or `"AllAtOnce"`, with its values in `timeBasedCanary` or `timeBasedLinear`                    |
| `ZonalConfig`          | Deploys to one Availability Zone at a time, with `firstZoneMonitorDurationInSeconds`, `monitorDurationInSeconds` and `minimumHealthyHostsPerZone` |

Deploy needs the permissions `CreateDeploymentConfig`, `GetDeploymentConfig` and `DeleteDeploymentConfig` of `codedeploy`.

### `CodeDeployOnPremisesInstance`

Set either `IamUserArn` or `IamSessionArn`, but not both.

| Parameter       | Description                                                                            |
| :-------------- | :------------------------------------------------------------------------------------- |
| `InstanceName`  | Required. The name of the server in CodeDeploy, unique in the account and region       |
| `IamUserArn`    | The ARN of the IAM user that the server signs in as. Each user can register one server |
| `IamSessionArn` | The ARN of the role session that the server signs in as                                |

Deploy needs the permissions `RegisterOnPremisesInstance`, `GetOnPremisesInstance` and `DeregisterOnPremisesInstance` of `codedeploy`.

### `CodeDeployApplication` and `CodeDeployDeploymentGroup`

Deploy needs these permissions of `codedeploy`, and `iam:PassRole` for the role of a deployment group:

| Resource         | Permissions                                                                                     |
| :--------------- | :---------------------------------------------------------------------------------------------- |
| Application      | `CreateApplication`, `GetApplication`, `DeleteApplication`                                      |
| Deployment group | `CreateDeploymentGroup`, `GetDeploymentGroup`, `UpdateDeploymentGroup`, `DeleteDeploymentGroup` |
