# AWS CodeDeploy

A CodeDeploy deployment configuration sets how fast a deployment moves to new code, and how many instances must stay healthy meanwhile.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                                     | Manages                               | Status       |
| :-------------------------------------------------------- | :------------------------------------ | :----------- |
| [`CodeDeployDeploymentConfig`](#deployment-configuration) | A named set of rules for a deployment | **Untested** |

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

## Reference

| Parameter              | Description                                                                                                                                       |
| :--------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DeploymentConfigName` | Required. 1 to 100 letters, digits and `+=,.@_-`                                                                                                  |
| `ComputePlatform`      | `"Server"`, `"Lambda"` or `"ECS"`                                                                                                                 |
| `MinimumHealthyHosts`  | `type` is `"HOST_COUNT"` or `"FLEET_PERCENT"`, with its `value`                                                                                   |
| `TrafficRoutingConfig` | `type` is `"TimeBasedCanary"`, `"TimeBasedLinear"` or `"AllAtOnce"`, with its values in `timeBasedCanary` or `timeBasedLinear`                    |
| `ZonalConfig`          | Deploys to one Availability Zone at a time, with `firstZoneMonitorDurationInSeconds`, `monitorDurationInSeconds` and `minimumHealthyHostsPerZone` |

Deploy needs the permissions `CreateDeploymentConfig`, `GetDeploymentConfig` and `DeleteDeploymentConfig` of `codedeploy`.
