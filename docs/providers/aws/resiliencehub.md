# AWS Resilience Hub

AWS Resilience Hub checks how well an application would survive an outage. A resiliency policy sets how fast the application must recover, and an assessment compares the application with the policy. [Resilience Hub V2](./resiliencehubv2.md) has resources of its own.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class                                                 | Manages                              | Status       |
| :---------------------------------------------------- | :----------------------------------- | :----------- |
| [`ResilienceHubResiliencyPolicy`](#resiliency-policy) | How fast an application must recover | **Untested** |
| [`ResilienceHubApp`](#app)                            | An application to assess             | **Untested** |

Resilience Hub is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-resiliencehub")
```

Import the classes from the path of the service, `@notation/aws/resources/resiliencehub`.

## Resiliency policy

This policy allows an hour without the service, and the loss of the last five minutes of data:

```ts [infra/resilience.ts]
import { ResilienceHubResiliencyPolicy } from "@notation/aws/resources/resiliencehub";

const target = { rtoInSecs: 3600, rpoInSecs: 300 };

export const policy = new ResilienceHubResiliencyPolicy("resilience:policy", {
  config: {
    PolicyName: "shop",
    Tier: "Critical",
    Policy: { SOFTWARE: target, HARDWARE: target, AZ: target },
  },
});
```

The keys of `Policy` are the types of outage: `SOFTWARE`, `HARDWARE`, `AZ` and `REGION`. `rtoInSecs` is the time to recover, and `rpoInSecs` is the time for which data can be lost. All parameters can change, but deploy refuses to remove `PolicyDescription` or `DataLocationConstraint`.

## App

```ts [infra/resilience.ts]
import { ResilienceHubApp } from "@notation/aws/resources/resiliencehub";

export const shop = new ResilienceHubApp("resilience:shop", {
  config: {
    AppName: "shop",
    PolicyArn: policy.outputRef("PolicyArn"),
    AssessmentSchedule: "Daily",
    PermissionModel: { type: "RoleBased", invokerRoleName: "resilience-hub" },
  },
});
```

**A new app is empty.** Add its resources and publish a version in Resilience Hub before you run an assessment.

`AppName` and `AwsApplicationArn` can't change. Deploy refuses to remove `Description`, `PolicyArn`, `PermissionModel` or `EventSubscriptions`. Notation doesn't manage the tags of an app.

**Destroying an app deletes its assessments.** Deploy waits until the app is gone, and doesn't force the deletion.

## After an interrupted create

AWS assigns the ID. If a deploy stops during the create, look for the resource in AWS before you deploy again, and delete it if it is yours.

## Permissions

Deploy needs these permissions of `resiliencehub`:

| Resource          | Permissions                                                                                                                                              |
| :---------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Resiliency policy | `CreateResiliencyPolicy`, `DescribeResiliencyPolicy`, `UpdateResiliencyPolicy`, `DeleteResiliencyPolicy`, and `TagResource` and `UntagResource` for tags |
| App               | `CreateApp`, `DescribeApp`, `UpdateApp`, `DeleteApp`, and `iam:PassRole` for the role in `invokerRoleName`                                               |
