# AWS DataSync

DataSync copies files between your own storage and AWS, or between AWS services. An agent is a virtual machine that reads your storage, and a task says what to copy and when.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                     | Manages                             | Status       |
| :------------------------ | :---------------------------------- | :----------- |
| [`DataSyncTask`](#task)   | A copy from one location to another | **Untested** |
| [`DataSyncAgent`](#agent) | An activated agent                  | **Untested** |

DataSync is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-datasync")
```

Import the classes from the path of the service, `@notation/aws/resources/datasync`.

Notation doesn't manage locations, which are the storage at each end of a copy. Create them outside Notation and use their ARNs.

Deploy refuses to remove most optional settings once they are set, because AWS doesn't document how. Set another value instead. `Tags`, `ManifestConfig` and `TaskReportConfig` can be removed.

If someone deletes an agent or a task in AWS, deploy can fail instead of creating it again, because AWS doesn't document the error for a missing one.

## Task

This task copies new and changed files every night:

```ts [infra/files.ts]
import { DataSyncTask } from "@notation/aws/resources/datasync";

export const nightly = new DataSyncTask("files:nightly", {
  config: {
    Name: "shop-nightly",
    SourceLocationArn:
      "arn:aws:datasync:eu-west-1:123456789012:location/loc-0123456789abcdef0",
    DestinationLocationArn:
      "arn:aws:datasync:eu-west-1:123456789012:location/loc-0123456789abcdef1",
    Schedule: { ScheduleExpression: "cron(0 2 * * ? *)", Status: "ENABLED" },
  },
});
```

**The defaults overwrite files at the destination.** Set `Options.OverwriteMode` to `"NEVER"` to keep them. With `Options.PreserveDeletedFiles` set to `"REMOVE"`, DataSync also deletes files that aren't in the source.

Deploy compares `Options` and `Schedule` as a whole with what AWS returns. If you set one of them, set all its values, because deploy otherwise updates the task every time.

The locations and `TaskMode` can't change. Deploy doesn't start the task, and destroy keeps the copied files. A task can become `UNAVAILABLE` while its agent is offline, and deploy doesn't report that.

## Agent

First run the agent's virtual machine, and get its activation key:

```ts [infra/files.ts]
import { DataSyncAgent } from "@notation/aws/resources/datasync";
import { sources } from "@notation/std/resources";

const activationKey = new sources.Env("files:activation-key", {
  // Without `track`, each deploy would try to replace the agent.
  config: { key: "DATASYNC_ACTIVATION_KEY", track: "hmac" },
});

export const office = new DataSyncAgent("files:office", {
  config: {
    ActivationKey: activationKey.credentials.value,
    Name: "office",
  },
});
```

Set `NOTATION_TRACK_KEY` too, which `track: "hmac"` needs. [Secrets](../../core/secrets.md) describes sources and `track`.

An unused key expires after 30 minutes. **Keep the same key in the variable after the create**, because deploy refuses another one. Only `Name` and `Tags` can change. To use a VPC endpoint, set `VpcEndpointId`, `SubnetArns` and `SecurityGroupArns`.

Destroy ends the activation, and leaves the virtual machine. Delete the locations that use the agent first.

## Permissions

| Resource | Permissions of `datasync`                                    |
| :------- | :----------------------------------------------------------- |
| Task     | `CreateTask`, `DescribeTask`, `UpdateTask`, `DeleteTask`     |
| Agent    | `CreateAgent`, `DescribeAgent`, `UpdateAgent`, `DeleteAgent` |
| Both     | `ListTagsForResource`, `TagResource`, `UntagResource`        |

A task with a manifest or a report also needs `iam:PassRole` for its role. To remove the network interfaces of a deleted task, AWS needs `ec2:DeleteNetworkInterface`, `ec2:DescribeNetworkInterfaces` and `ec2:ModifyNetworkInterfaceAttribute`.
