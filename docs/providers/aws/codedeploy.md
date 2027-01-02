# AWS CodeDeploy

AWS CodeDeploy moves new code to Lambda functions, ECS services and servers. Notation manages two parts of it: the rules for how fast a deployment moves, and the registration of your own servers.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                     | Manages                               | Status       |
| :-------------------------------------------------------- | :------------------------------------ | :----------- |
| [`CodeDeployDeploymentConfig`](#deployment-configuration) | A named set of rules for a deployment | **Untested** |
| [`CodeDeployOnPremisesInstance`](#on-premises-instance) | A server outside EC2 that CodeDeploy can deploy to | **Untested** |

CodeDeploy is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-codedeploy")
```

## Deployment configuration

Import the class from the path of the service, `@notation/aws/resources/codedeploy`. This configuration sends 10% of the traffic to a new version of a Lambda function, and the rest 5 minutes later:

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

| Parameter | Description |
| :--- | :--- |
| `InstanceName` | Required. The name of the server in CodeDeploy, unique in the account and region |
| `IamUserArn` | The ARN of the IAM user that the server signs in as. Each user can register one server |
| `IamSessionArn` | The ARN of the role session that the server signs in as |

Deploy needs the permissions `RegisterOnPremisesInstance`, `GetOnPremisesInstance` and `DeregisterOnPremisesInstance` of `codedeploy`.
