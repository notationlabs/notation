# Application Auto Scaling

Application Auto Scaling changes the capacity of AWS services other than EC2 Auto Scaling groups, such as the number of tasks of an ECS service. You first register what can scale, and the limits that it stays within. This is a scalable target.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                        | Manages                              | Status       |
| :----------------------------------------------------------- | :----------------------------------- | :----------- |
| [`ApplicationAutoScalingScalableTarget`](#scalable-target)   | What can scale, and its limits       | **Untested** |
| [`ApplicationAutoScalingScheduledAction`](#scheduled-action) | A change of the limits at a set time | **Untested** |
| [`ApplicationAutoScalingScalingPolicy`](#scaling-policy)     | A rule that scales with a metric     | **Untested** |

Application Auto Scaling is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-application-auto-scaling")
```

Import the classes from the path of the service, `@notation/aws/resources/application-auto-scaling`.

## Scalable target

This lets an ECS service run 2 to 10 tasks:

```ts [infra/checkout.ts]
import { ApplicationAutoScalingScalableTarget } from "@notation/aws/resources/application-auto-scaling";

export const checkout = new ApplicationAutoScalingScalableTarget("checkout", {
  config: {
    ServiceNamespace: "ecs",
    ResourceId: "service/shop/checkout",
    ScalableDimension: "ecs:service:DesiredCount",
    MinCapacity: 2,
    MaxCapacity: 10,
  },
});
```

`ServiceNamespace`, `ResourceId` and `ScalableDimension` identify the target. They are fixed, and the form of `ResourceId` depends on the service.

- **AWS can change the capacity at once.** If the service runs 1 task when you deploy this target, AWS starts another.
- **A delete also deletes the scaling policies and scheduled actions of the target**, including those that others made. Deploy asks you to approve the loss. The ECS service itself stays.
- Set `RoleARN` only for a service that needs a role of yours, such as EMR. For the others, AWS uses a role of its own. If you set another role, each deploy can plan the same change.
- To pause scaling, set all three members of `SuspendedState`: `DynamicScalingInSuspended`, `DynamicScalingOutSuspended` and `ScheduledScalingSuspended`. To resume it, set them to `false`. Deploy refuses to remove `SuspendedState` or `RoleARN`, because AWS keeps a setting that an update leaves out.
- `Tags` is an object. Deploy removes a tag that isn't in your code.

A scheduled action changes `MinCapacity` and `MaxCapacity` of the target when it runs. The next deploy of the target then puts back the limits in your code.

## Scheduled action

This raises the limits each morning:

```ts [infra/checkout.ts]
import { ApplicationAutoScalingScheduledAction } from "@notation/aws/resources/application-auto-scaling";

export const morning = new ApplicationAutoScalingScheduledAction("morning", {
  config: {
    ScheduledActionName: "checkout-morning",
    ServiceNamespace: checkout.outputRef("ServiceNamespace"),
    ResourceId: checkout.outputRef("ResourceId"),
    ScalableDimension: checkout.outputRef("ScalableDimension"),
    Schedule: "cron(0 8 * * ? *)",
    Timezone: "Europe/Stockholm",
    ScalableTargetAction: { MinCapacity: 4, MaxCapacity: 20 },
  },
});
```

`outputRef` makes deploy register the target first. `Schedule` is `at(…)`, `rate(…)` or `cron(…)` with six fields. `StartTime` and `EndTime` are JavaScript `Date` objects, and bound a schedule that repeats. Deploy refuses to remove `Timezone`, so set it to `"UTC"` instead.

The name and the three fields of the target are fixed. The other settings can change. Amazon MSK clusters don't support scheduled actions.

## Scaling policy

This adds and removes tasks to keep their average CPU use near 60%:

```ts [infra/checkout.ts]
import { ApplicationAutoScalingScalingPolicy } from "@notation/aws/resources/application-auto-scaling";

export const cpu = new ApplicationAutoScalingScalingPolicy("checkout:cpu", {
  config: {
    PolicyName: "checkout-cpu",
    ServiceNamespace: checkout.outputRef("ServiceNamespace"),
    ResourceId: checkout.outputRef("ResourceId"),
    ScalableDimension: checkout.outputRef("ScalableDimension"),
    PolicyType: "TargetTrackingScaling",
    TargetTrackingScalingPolicyConfiguration: {
      TargetValue: 60,
      PredefinedMetricSpecification: {
        PredefinedMetricType: "ECSServiceAverageCPUUtilization",
      },
    },
  },
});
```

| `PolicyType`              | Settings                                   | What it does                                                                                  |
| :------------------------ | :----------------------------------------- | :-------------------------------------------------------------------------------------------- |
| `"TargetTrackingScaling"` | `TargetTrackingScalingPolicyConfiguration` | Keeps a metric near a value. AWS makes the alarms                                             |
| `"StepScaling"`           | `StepScalingPolicyConfiguration`           | Scales in steps when your own alarm fires. Give the alarm the output `PolicyARN` as an action |
| `"PredictiveScaling"`     | `PredictiveScalingPolicyConfiguration`     | Scales ahead of a forecast. Only for ECS                                                      |

Only the settings can change, and deploy refuses to remove them. The capacity no longer follows the metric after a destroy. Your own alarm for a step scaling policy stays.

## Resources that already exist

Deploy reads a target, an action or a policy before it creates it, and refuses one that exists. **If someone else creates it between the read and the create, deploy overwrites it**, because AWS uses the same call to create and to update.

## Permissions

| Resource         | Permissions                                                                                                                                                                                                                                                                            |
| :--------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scalable target  | `application-autoscaling:RegisterScalableTarget`, `application-autoscaling:DescribeScalableTargets`, `application-autoscaling:DeregisterScalableTarget`, `application-autoscaling:ListTagsForResource`, `application-autoscaling:TagResource`, `application-autoscaling:UntagResource` |
| Scheduled action | `application-autoscaling:PutScheduledAction`, `application-autoscaling:DescribeScheduledActions`, `application-autoscaling:DeleteScheduledAction`                                                                                                                                      |
| Scaling policy   | `application-autoscaling:PutScalingPolicy`, `application-autoscaling:DescribeScalingPolicies`, `application-autoscaling:DeleteScalingPolicy`                                                                                                                                           |

Deploy also needs `iam:PassRole` if you set `RoleARN`, and `iam:CreateServiceLinkedRole` the first time that the account scales a service.
