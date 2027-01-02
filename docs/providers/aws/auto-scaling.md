# Amazon EC2 Auto Scaling

An Auto Scaling group keeps a number of EC2 instances running. Notation manages the group, its warm pool, the instances that you attach yourself, and the resources that decide when the group changes its size and what happens when it does.

> **All of these resources except `AutoScalingGroup` are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                    | Manages                                               | Status       |
| :------------------------------------------------------- | :---------------------------------------------------- | :----------- |
| [`AutoScalingGroup`](#auto-scaling-group)                | A number of instances that are kept running           | Tested       |
| [`AutoScalingScalingPolicy`](#scaling-policy)            | How a group reacts to its load                        | **Untested** |
| [`AutoScalingScheduledAction`](#scheduled-action)        | A change of size at a set time                        | **Untested** |
| [`AutoScalingLifecycleHook`](#lifecycle-hook)            | A pause while an instance starts or stops             | **Untested** |
| [`AutoScalingNotificationConfiguration`](#notifications) | Messages to an SNS topic when instances start or stop | **Untested** |
| [`AutoScalingWarmPool`](#warm-pool)                      | Prepared instances that join a group quickly          | **Untested** |
| [`AutoScalingInstanceAttachment`](#instance-attachment)  | An existing instance that joins a group               | **Untested** |

EC2 Auto Scaling is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-auto-scaling")
```

Import the classes from the path of the service, `@notation/aws/resources/auto-scaling`. To scale other services, such as ECS, use [Application Auto Scaling](./application-auto-scaling.md).

## Auto Scaling group

The group starts its instances from a [launch template](./ec2.md#launch-template), spreads them over subnets, and replaces an instance that fails:

```ts [infra/group.ts]
import { AutoScalingGroup } from "@notation/aws/resources/auto-scaling";
import { template } from "./web";

export const group = new AutoScalingGroup("shop-web-group", {
  config: {
    AutoScalingGroupName: "shop-web",
    LaunchTemplate: {
      LaunchTemplateId: template.outputRef("LaunchTemplateId"),
      Version: template.outputRef("DefaultVersion"), // <- follows the template
    },
    SubnetIds: ["subnet-0a1b2c3d4e5f67890", "subnet-0f9e8d7c6b5a43210"],
    MinSize: 2,
    MaxSize: 6,
    PropagatedTags: { Name: "shop-web" },
  },
});
```

**A new version of the template only applies to instances that start later.** Deploy doesn't replace the running ones. To do that, start an instance refresh in EC2. Deploy also doesn't wait until new instances are in service, so a group whose instances fail to start doesn't fail the deploy.

### Size

The group keeps `DesiredCapacity` instances, between `MinSize` and `MaxSize`. Scaling policies change the desired capacity all the time, so **deploy only sets `DesiredCapacity` when you change it in your code**. It starts at `MinSize` if you leave it out.

A lower `MaxSize` or `DesiredCapacity` can terminate running instances, and the data on them is lost. If a scheduled action changes `MinSize` or `MaxSize`, the next deploy sets them back to your config.

### Deletes and replacements

**If you destroy the group or remove it from your code, deploy terminates all its instances.** It sets the size to 0, waits until the instances are gone, and then deletes the group. AWS deletes its scaling policies, scheduled actions and lifecycle hooks with it. Deploy changes nothing and fails if the group:

- has `DeletionProtection` `"prevent-all-deletion"`, or `"prevent-force-deletion"` and instances
- has an instance that is protected from scale-in
- has a warm pool that isn't in your code. Deploy deletes an [`AutoScalingWarmPool`](#warm-pool) before the group
- was deleted, and someone else made one with the same name

Deploy never takes over a group that has the name. It refuses these changes, because they can terminate running instances:

- A new `AutoScalingGroupName`, or any other change that would replace the group. Declare another group and move the traffic to it. Only `--replace` can replace a group.
- A change between `LaunchTemplate` and `MixedInstancesPolicy`, also if someone made it outside your code.

### Parameters

| Parameter                                                                                                                                                                   | Description                                                                                                                                     |
| :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------- |
| `AutoScalingGroupName`                                                                                                                                                      | Required. Up to 255 characters, without spaces and colons                                                                                       |
| `LaunchTemplate`, `MixedInstancesPolicy`                                                                                                                                    | Set exactly one. A mixed instances policy combines instance types, or Spot and On-Demand instances. `Version` is `$Default` if you leave it out |
| `SubnetIds`                                                                                                                                                                 | Required                                                                                                                                        |
| `MinSize`, `MaxSize`                                                                                                                                                        | Required                                                                                                                                        |
| `DesiredCapacity`, `DesiredCapacityType`                                                                                                                                    | See [Size](#size). The type is `"units"`, `"vcpu"` or `"memory-mib"`                                                                            |
| `TrafficSources`                                                                                                                                                            | The target groups and load balancers that get the instances, each with `Identifier` and `Type`. `"elbv2"` is the type of a target group         |
| `HealthCheckType`                                                                                                                                                           | `"ELB"`, `"EBS"` or `"VPC_LATTICE"`, or several with commas. `EC2` is always checked                                                            |
| `HealthCheckGracePeriod`, `DefaultInstanceWarmup`, `DefaultCooldown`, `MaxInstanceLifetime`                                                                                 | In seconds                                                                                                                                      |
| `Tags`, `PropagatedTags`                                                                                                                                                    | The tags of only the group, and the tags that new instances get too. A change doesn't reach running instances                                   |
| `TerminationPolicies`, `NewInstancesProtectedFromScaleIn`, `InstanceMaintenancePolicy`, `CapacityRebalance`                                                                 | Which instances the group terminates, and when                                                                                                  |
| `DeletionProtection`                                                                                                                                                        | `"none"`, `"prevent-force-deletion"` or `"prevent-all-deletion"`                                                                                |
| `PlacementGroup`, `AvailabilityZoneDistribution`, `AvailabilityZoneImpairmentPolicy`, `CapacityReservationSpecification`, `InstanceLifecyclePolicy`, `ServiceLinkedRoleARN` | As in the AWS API                                                                                                                               |

When `TrafficSources` changes, deploy attaches the new ones, waits until they are ready, and then detaches the old ones. Deploy ignores the traffic sources of the group if you never set the parameter. To detach all, use an empty list.

AWS keeps some settings when an update leaves them out: the members of `MixedInstancesPolicy`, `TrafficSources`, and the last four in the table. Deploy refuses to remove them from your code, so give them another value instead.

Notation doesn't support launch configurations, which AWS has replaced with launch templates. It also leaves out `AvailabilityZones`, distribution segments and the option to skip the check for zonal shift. It doesn't manage suspended processes, the metrics of the group or instance refreshes. To attach load balancers, use `TrafficSources` instead of `TargetGroupARNs` and `LoadBalancerNames`.

The output is `AutoScalingGroupARN`.

## What the other resources have in common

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

## Warm pool

An instance that has to install software can take minutes before it helps. A warm pool has instances that are already prepared, so that the group can start them quickly:

```ts [infra/web.ts]
import { AutoScalingWarmPool } from "@notation/aws/resources/auto-scaling";

export const pool = new AutoScalingWarmPool("web:pool", {
  config: {
    AutoScalingGroupName: "shop-web",
    MinSize: 2,
    PoolState: "Stopped",
    InstanceReusePolicy: { ReuseOnScaleIn: true },
  },
});
```

| Parameter                  | Description                                                                                                                                    |
| :------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------- |
| `AutoScalingGroupName`     | Required. Can't change                                                                                                                         |
| `MinSize`                  | How many instances the pool always keeps. Default `0`                                                                                          |
| `MaxGroupPreparedCapacity` | How many instances the group and the pool have together. Without it, AWS uses the `MaxSize` of the group                                       |
| `PoolState`                | `"Stopped"` (default), `"Running"` or `"Hibernated"`. You pay for running instances, and for the disks of the others                           |
| `InstanceReusePolicy`      | Whether an instance goes back to the pool when the group gets smaller. Deploy refuses to remove it, so set `ReuseOnScaleIn` to `false` instead |

**Deleting the pool terminates its instances.** Deploy and destroy ask you to approve this loss first. Deploy doesn't force the delete, so lifecycle hooks can still run, and it waits until the pool is gone. Deploy doesn't wait until the instances of a new pool are ready.

Deploy refuses to take over a pool that already exists. But AWS creates and changes a pool with the same call, so deploy overwrites a pool that someone else makes at the same moment.

## Instance attachment

A group normally starts its own instances. This adds an instance that is already running:

```ts [infra/web.ts]
import { AutoScalingInstanceAttachment } from "@notation/aws/resources/auto-scaling";

export const first = new AutoScalingInstanceAttachment("web:first", {
  config: {
    AutoScalingGroupName: "shop-web",
    InstanceId: "i-0123456789abcdef0",
    ProtectedFromScaleIn: true,
  },
});
```

**From then on, the group can terminate the instance**, for example when the instance fails a health check. `ProtectedFromScaleIn` is required, and only stops the group from terminating the instance when it gets smaller.

- Create raises the desired capacity of the group by 1, so `MaxSize` needs room for that. Deploy waits until the instance is in service, and then sets the protection.
- **Deploy refuses an instance that is already in a group**, also in this one.
- If the instance leaves the group outside your code, the next deploy that looks for drift attaches it again.
- Delete detaches the instance, leaves it running, and lowers the desired capacity by 1. Load balancers of the group then stop sending it traffic. Deploy and destroy ask you to approve this loss first.
- AWS refuses the detach if the group would have fewer than `MinSize` instances. Lower `MinSize` first.
- Deploy refuses to detach an instance that is on standby or in the warm pool. Put it in service first.

Only `ProtectedFromScaleIn` can change.

## Permissions

| Resource            | Permissions                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| :------------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Group               | `autoscaling:CreateAutoScalingGroup`, `autoscaling:DescribeAutoScalingGroups`, `autoscaling:UpdateAutoScalingGroup`, `autoscaling:DeleteAutoScalingGroup`, `autoscaling:CreateOrUpdateTags`, `autoscaling:DeleteTags`, `autoscaling:AttachTrafficSources`, `autoscaling:DetachTrafficSources`, `autoscaling:DescribeTrafficSources`, and the permissions to start an instance from the template, such as `ec2:RunInstances` and `iam:PassRole` |
| Scaling policy      | `autoscaling:PutScalingPolicy`, `autoscaling:DescribePolicies`, `autoscaling:DeletePolicy`                                                                                                                                                                                                                                                                                                                                                     |
| Scheduled action    | `autoscaling:PutScheduledUpdateGroupAction`, `autoscaling:DescribeScheduledActions`, `autoscaling:DeleteScheduledAction`                                                                                                                                                                                                                                                                                                                       |
| Lifecycle hook      | `autoscaling:PutLifecycleHook`, `autoscaling:DescribeLifecycleHooks`, `autoscaling:DeleteLifecycleHook`, and `iam:PassRole` for the role                                                                                                                                                                                                                                                                                                       |
| Notifications       | `autoscaling:PutNotificationConfiguration`, `autoscaling:DescribeNotificationConfigurations`, `autoscaling:DeleteNotificationConfiguration`                                                                                                                                                                                                                                                                                                    |
| Warm pool           | `autoscaling:PutWarmPool`, `autoscaling:DescribeWarmPool`, `autoscaling:DeleteWarmPool`, `autoscaling:DescribeAutoScalingGroups`                                                                                                                                                                                                                                                                                                               |
| Instance attachment | `autoscaling:AttachInstances`, `autoscaling:DescribeAutoScalingInstances`, `autoscaling:SetInstanceProtection`, `autoscaling:DetachInstances`                                                                                                                                                                                                                                                                                                  |
