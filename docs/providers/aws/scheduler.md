# EventBridge Scheduler

An EventBridge Scheduler schedule calls one AWS resource or API at a rate, on a cron expression or once. Use `Schedule` when you need a time zone, a start or end date, or a target that isn't a Lambda function. To run a Lambda function on a UTC schedule, use [`schedule()`](./event-bridge.md#scheduled-rules), which also makes the permissions.

This example sends a message to a queue at 9:00 in London on each weekday:

```ts [infra/digest.ts]
import { deployment } from "@notation/core";
import { scheduler } from "@notation/aws/resources";
import { digestQueue } from "./queues";

const { app, stage } = deployment();

export const digest = new scheduler.Schedule("digest", {
  config: {
    GroupName: "default",
    Name: `${app}--${stage}--digest`,
    ScheduleExpression: "cron(0 9 ? * MON-FRI *)",
    ScheduleExpressionTimezone: "Europe/London",
    FlexibleTimeWindow: { Mode: "OFF" },
    Target: {
      Arn: digestQueue.arn,
      RoleArn: "arn:aws:iam::123456789012:role/digest-scheduler", // <- a role you made
      Input: JSON.stringify({ job: "digest" }),
    },
  },
});
```

`digestQueue` is a [`queue()`](./sqs.md). Its `arn` is an output ref, so deploy creates the queue before the schedule.

## Schedule groups

Every account has a group named `default`. Make your own group to tag schedules together, because Scheduler can't tag a single schedule:

```ts [infra/reports.ts]
import { scheduler } from "@notation/aws/resources";

export const reports = new scheduler.ScheduleGroup("reports", {
  config: { Name: "shop-reports", Tags: { team: "finance" } },
});
```

Set `GroupName: reports.outputRef("Name")` in a `Schedule` to put it in the group.

**Deleting a group also deletes every schedule in it**, including those that Notation didn't make. Those schedules can still run while AWS deletes the group, and for a short time afterwards. Deploy waits until the group is gone.

For the same reason, deploy refuses to change `Name`, which would [replace](../../core/reconciliation.md#replacement) the group. Declare a second group with another ID, move the schedules to it, and then remove the old one.

Deploy fails if the group already exists, and doesn't take over the `default` group.

The live test creates an empty group, changes its tags, repairs it and destroys it. It doesn't delete a group that has schedules.

## Execution role

Scheduler assumes the role in `Target.RoleArn` to call the target. Notation doesn't have a resource for this role, so create it outside Notation. The role needs:

- A trust policy that lets `scheduler.amazonaws.com` assume it. If the policy limits `aws:SourceArn`, use the ARN of the schedule group.
- Permission to call the target, such as `sqs:SendMessage`.
- `sqs:SendMessage` on the dead-letter queue, if you set `Target.DeadLetterConfig`.

**Scheduler doesn't check these last two permissions, or that the target exists.** Deploy succeeds, and each call then fails. Set a dead-letter queue to see the calls that fail.

A new role can take a few seconds to work, so deploy tries again for about a minute when Scheduler can't assume the role.

## When a schedule runs again

Scheduler runs some schedules as soon as they are created or enabled:

| Schedule | When it runs |
| :--- | :--- |
| `rate()` without `StartDate` | At once when it is created, or disabled and enabled again |
| `at()` with a time in the past | Within about 90 seconds after it is created or enabled |

**Deploy creates a schedule again if someone deleted it outside Notation, or if you change its name or group. A completed one-time schedule then runs a second time.** After a one-time schedule has run, remove it from your code, and the next deploy deletes it.

For the same reason, `ActionAfterCompletion` accepts only `"NONE"`. With `"DELETE"`, Scheduler would delete the completed schedule, and the next deploy would create it and could run it again.

When the name or group changes, deploy creates the new schedule before it deletes the old one. Both can call the target for a short time.

## Reference

### Schedule config

Deleting a schedule loses no stored data. Changes to `Name` or `GroupName` replace the schedule, and all other changes update it in place.

| Param | Description |
| :--- | :--- |
| `Name` | Required. 1 to 64 letters, digits and `-` `_` `.`, unique in the group |
| `GroupName` | Required. A schedule group that exists, such as `"default"` |
| `ScheduleExpression` | Required. `rate(5 minutes)`, `cron(0 9 * * ? *)` or `at(2030-12-31T23:00:00)` |
| `ScheduleExpressionTimezone` | A zone such as `"Europe/London"`, or an offset such as `"+01:00"`. Defaults to `"UTC"`. Abbreviations such as `"EST"` are refused |
| `StartDate`, `EndDate` | `Date` limits of a recurring schedule. A one-time schedule ignores them |
| `FlexibleTimeWindow` | Required. `{ Mode: "OFF" }`, or `{ Mode: "FLEXIBLE", MaximumWindowInMinutes }` with 1 to 1,440 minutes |
| `Target` | Required. The target's `Arn` and `RoleArn`, and its optional settings |
| `State` | `"ENABLED"` or `"DISABLED"`. Defaults to `"ENABLED"` |
| `Description` | Up to 512 characters |
| `KmsKeyArn` | A symmetric KMS key that encrypts `Target.Input` |
| `ActionAfterCompletion` | Only `"NONE"` |

The output `Arn` holds the ARN of the schedule.

### Target settings

| Setting | Description |
| :--- | :--- |
| `Arn` | A resource, or `arn:aws:scheduler:::aws-sdk:<service>:<action>` for an AWS API |
| `Input` | The text or JSON that the target receives |
| `RetryPolicy` | `MaximumRetryAttempts` from 0 to 185, and `MaximumEventAgeInSeconds` from 60 to 86,400. Each defaults to its maximum |
| `DeadLetterConfig` | The `Arn` of a standard SQS queue |
| `SqsParameters` | The `MessageGroupId`, which a FIFO queue requires |
| `KinesisParameters`, `EventBridgeParameters`, `SageMakerPipelineParameters`, `EcsParameters` | Settings for a target of that service |

`Schedule` doesn't support `EcsParameters.Tags` or event buses of the `eventsv2` service. In `EcsParameters.CapacityProviderStrategy`, set `weight` and `base` on each entry.

### Schedule group config

| Param | Description |
| :--- | :--- |
| `Name` | Required. 1 to 64 letters, digits and `-` `_` `.`, unique in the account and region. Can't change |
| `Tags` | Up to 50 tags as an object, without empty values. Deploy removes a tag that isn't in your code. Scheduler removes spaces at the start and end of keys and values, so leave them out |

### Existing schedules

Deploy fails if the group already has a schedule with the same name, and doesn't change that schedule. This can also happen when AWS created the schedule but its answer was lost. Check who made the schedule before you delete it (see [Recovery](../../core/recovery.md#unfinished-creates)).

### Permissions

Deploy needs `scheduler:CreateSchedule`, `scheduler:GetSchedule`, `scheduler:UpdateSchedule` and `scheduler:DeleteSchedule` on the schedule, and `iam:PassRole` on the execution role. With `KmsKeyArn`, deploy also needs `kms:DescribeKey`, `kms:GenerateDataKey` and `kms:Decrypt` on the key.

For a schedule group, deploy needs `CreateScheduleGroup`, `GetScheduleGroup`, `DeleteScheduleGroup`, `ListTagsForResource`, `TagResource` and `UntagResource` of `scheduler` on the group. To delete a group, it also needs `scheduler:DeleteSchedule` on `schedule/<group>/*`, even if the group is empty.
