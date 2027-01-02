# Amazon EC2 Auto Scaling

An Auto Scaling group keeps a number of EC2 instances running. These resources decide when a group changes its size, and what happens when it does. Notation has no resource for the group itself, so create it with another tool and pass its name.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                    | Manages                                               | Status       |
| :------------------------------------------------------- | :---------------------------------------------------- | :----------- |
| [`AutoScalingScalingPolicy`](#scaling-policy)            | How a group reacts to its load                        | **Untested** |
| [`AutoScalingScheduledAction`](#scheduled-action)        | A change of size at a set time                        | **Untested** |
| [`AutoScalingLifecycleHook`](#lifecycle-hook)            | A pause while an instance starts or stops             | **Untested** |
| [`AutoScalingNotificationConfiguration`](#notifications) | Messages to an SNS topic when instances start or stop | **Untested** |

EC2 Auto Scaling is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-auto-scaling")
```

Import the classes from the path of the service, `@notation/aws/resources/auto-scaling`. To scale other services, such as ECS, use [Application Auto Scaling](./application-auto-scaling.md).

## What the resources have in common

- **The name and the group are fixed.** Deploy refuses a change of `AutoScalingGroupName`, or of the name of a policy, an action or a hook.
- **Deploy refuses to take over a resource that exists.** It looks for the name first. If someone else creates the resource between that read and the create, deploy overwrites it, because AWS uses the same call for both.
- **You can't remove most settings again.** AWS doesn't say what an update does with a setting that it leaves out. Deploy refuses to remove such a setting, so give it another value instead.
- **A setting that you never set isn't compared.** Deploy leaves it as AWS has it.

## Scaling policy

This policy adds and removes instances to keep the average CPU use of the group at 50%:

```ts [infra/web.ts]
import { AutoScalingScalingPolicy } from "@notation/aws/resources/auto-scaling";

export const cpu = new AutoScalingScalingPolicy("web:cpu", {
  config: {
    AutoScalingGroupName: "shop-web",
    PolicyName: "cpu-50",
    PolicyType: "TargetTrackingScaling",
    TargetTrackingConfiguration: {
      PredefinedMetricSpecification: {
        PredefinedMetricType: "ASGAverageCPUUtilization",
      },
      TargetValue: 50,
    },
  },
});
```

`PolicyType` is required, and decides which other settings the policy needs:

| `PolicyType`              | Settings                                 |
| :------------------------ | :--------------------------------------- |
| `"TargetTrackingScaling"` | `TargetTrackingConfiguration`            |
| `"StepScaling"`           | `AdjustmentType` and `StepAdjustments`   |
| `"SimpleScaling"`         | `AdjustmentType` and `ScalingAdjustment` |
| `"PredictiveScaling"`     | `PredictiveScalingConfiguration`         |

To change the type, declare a policy with another ID and name, and remove the old one. Deploy refuses to remove the settings of the old type. Leave out `MinAdjustmentStep`, which AWS keeps only for old policies.

For target tracking, AWS creates the CloudWatch alarms itself, and deletes them with the policy. For a step or simple policy, use the output `PolicyARN` as the action of an alarm of your own. AWS keeps that alarm when you delete the policy.

## Scheduled action

This gives the group at least four instances from 8:00 on each weekday:

```ts [infra/web.ts]
import { AutoScalingScheduledAction } from "@notation/aws/resources/auto-scaling";

export const morning = new AutoScalingScheduledAction("web:morning", {
  config: {
    AutoScalingGroupName: "shop-web",
    ScheduledActionName: "weekday-morning",
    Recurrence: "0 8 * * 1-5",
    TimeZone: "Europe/Stockholm",
    MinSize: 4,
    MaxSize: 12,
  },
});
```

Set at least one of `MinSize`, `MaxSize` and `DesiredCapacity`. `Recurrence` is a cron expression with five fields. For an action that runs once, set `StartTime` to a JavaScript `Date` in the future instead.

Leave out `Time`, which AWS no longer uses. A group can't have two actions at the same time.

## Lifecycle hook

A hook gives an instance time to finish its work before AWS terminates it:

```ts [infra/web.ts]
import { AutoScalingLifecycleHook } from "@notation/aws/resources/auto-scaling";

export const drain = new AutoScalingLifecycleHook("web:drain", {
  config: {
    AutoScalingGroupName: "shop-web",
    LifecycleHookName: "drain",
    LifecycleTransition: "autoscaling:EC2_INSTANCE_TERMINATING",
    HeartbeatTimeout: 300,
    DefaultResult: "CONTINUE",
  },
});
```

The instance waits until your code completes the action, or until `HeartbeatTimeout` seconds have passed. The default is 3600 seconds. `DefaultResult` is what happens then: `"CONTINUE"` or `"ABANDON"`, the default.

To send a message for each waiting instance, set `NotificationTargetARN` to an SNS topic or an SQS queue, and `RoleARN` to a role that can publish to it. AWS sends a test message when you set the target. You can remove the target again, but not the role.

**When you delete a hook, AWS ends the waits that are in progress.** It abandons instances that are starting, and continues to terminate the others.

## Notifications

```ts [infra/web.ts]
import { AutoScalingNotificationConfiguration } from "@notation/aws/resources/auto-scaling";

export const failures = new AutoScalingNotificationConfiguration(
  "web:failures",
  {
    config: {
      AutoScalingGroupName: "shop-web",
      TopicARN: "arn:aws:sns:eu-west-1:123456789012:alerts",
      NotificationTypes: [
        "autoscaling:EC2_INSTANCE_LAUNCH_ERROR",
        "autoscaling:EC2_INSTANCE_TERMINATE_ERROR",
      ],
    },
  },
);
```

A group has one configuration for each topic, so put all the types for a topic in one resource. Only `NotificationTypes` can change. **Deploy doesn't notice if someone changes the types in AWS.** It only checks that the group still sends something to the topic.

## Permissions

| Resource         | Permissions                                                                                                                                 |
| :--------------- | :------------------------------------------------------------------------------------------------------------------------------------------ |
| Scaling policy   | `autoscaling:PutScalingPolicy`, `autoscaling:DescribePolicies`, `autoscaling:DeletePolicy`                                                  |
| Scheduled action | `autoscaling:PutScheduledUpdateGroupAction`, `autoscaling:DescribeScheduledActions`, `autoscaling:DeleteScheduledAction`                    |
| Lifecycle hook   | `autoscaling:PutLifecycleHook`, `autoscaling:DescribeLifecycleHooks`, `autoscaling:DeleteLifecycleHook`, and `iam:PassRole` for the role    |
| Notifications    | `autoscaling:PutNotificationConfiguration`, `autoscaling:DescribeNotificationConfigurations`, `autoscaling:DeleteNotificationConfiguration` |
