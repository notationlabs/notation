# AWS Batch

AWS Batch runs containers that do a piece of work and then stop, such as a nightly report. You submit a job to a queue, and Batch starts it when there is room in one of the queue's compute environments. A job definition says which container the job runs.

| Class                                                            | Manages                                            |
| :--------------------------------------------------------------- | :------------------------------------------------- |
| [`BatchComputeEnvironment`](#compute-environment)                | The Fargate, EC2 or EKS capacity that runs jobs    |
| [`BatchJobQueue`](#job-queue)                                    | A queue that holds jobs until they start           |
| [`BatchJobDefinition`](#job-definition)                          | One revision of a job definition                   |
| [`BatchSchedulingPolicy`](#scheduling-policy) (**Untested**)     | How a queue divides its capacity                   |
| [`BatchConsumableResource`](#consumable-resource) (**Untested**) | A limited supply that jobs share, such as licenses |

Notation doesn't submit jobs, and it doesn't manage service environments.

Batch is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-batch")
```

Import the classes from the path of the service, `@notation/aws/resources/batch`. This declares everything that a report job on Fargate needs:

```ts [infra/reports.ts]
import {
  BatchComputeEnvironment,
  BatchJobDefinition,
  BatchJobQueue,
} from "@notation/aws/resources/batch";

const fargate = new BatchComputeEnvironment("reports:fargate", {
  config: {
    ComputeEnvironmentName: "reports",
    Type: "MANAGED",
    ComputeResources: {
      type: "FARGATE",
      maxvCpus: 4,
      subnets: ["subnet-0123456789abcdef0"],
      securityGroupIds: ["sg-0123456789abcdef0"],
    },
  },
});

export const queue = new BatchJobQueue("reports:queue", {
  config: {
    JobQueueName: "reports",
    Priority: 1,
    ComputeEnvironmentOrder: [
      {
        order: 1,
        computeEnvironment: fargate.outputRef("ComputeEnvironmentArn"),
      },
    ],
  },
});

export const report = new BatchJobDefinition("reports:daily", {
  config: {
    JobDefinitionName: "daily-report",
    Type: "container",
    PlatformCapabilities: ["FARGATE"],
    ContainerProperties: {
      image: "123456789012.dkr.ecr.eu-west-2.amazonaws.com/report:1.4.0",
      command: ["node", "report.js", "--day", "Ref::day"],
      executionRoleArn: "arn:aws:iam::123456789012:role/report-start",
      resourceRequirements: [
        { type: "VCPU", value: "1" },
        { type: "MEMORY", value: "2048" },
      ],
      secrets: [
        {
          name: "DATABASE_URL",
          valueFrom:
            "arn:aws:secretsmanager:eu-west-2:123456789012:secret:reports-db",
        },
      ],
    },
    Parameters: { day: "yesterday" },
  },
});
```

These resources are free. You pay for the capacity that jobs use, and for EC2 instances that `minvCpus` keeps running.

## Names and failed deploys

**Deploy never takes over a compute environment or a queue that already exists.** It fails if the name is taken. If a deploy was interrupted during a create, the next one can fail for this reason too. Check the resource in AWS Batch, and delete it there only if it is yours.

Batch checks some settings only after it accepts a create or an update, and then reports the status `INVALID`, such as for a service role that it can't use. Deploy fails with the reason that Batch gives. Correct the cause in AWS and deploy again, or delete the resource in AWS, so that the next deploy creates it again.

## Compute environment

The outputs are `ComputeEnvironmentArn` and `EcsClusterArn`.

| Parameter                | Description                                                                                                                         |
| :----------------------- | :---------------------------------------------------------------------------------------------------------------------------------- |
| `ComputeEnvironmentName` | Required and fixed. Up to 128 letters, digits, `-` and `_`                                                                          |
| `Type`                   | Required and fixed. Batch starts and stops the capacity of a `"MANAGED"` environment. You run the instances of an `"UNMANAGED"` one |
| `State`                  | `"ENABLED"` or `"DISABLED"`. In a disabled environment, running jobs continue and no more jobs start. Default `"ENABLED"`           |
| `ComputeResources`       | The capacity of a managed environment. `type` is `"FARGATE"`, `"FARGATE_SPOT"`, `"EC2"`, `"SPOT"` or `"ECS_MANAGED_INSTANCES"`      |
| `UnmanagedvCpus`         | The vCPUs of an unmanaged environment                                                                                               |
| `ServiceRole`            | The role that Batch uses. An unmanaged environment needs one. A managed one uses Batch's own service-linked role by default         |
| `EksConfiguration`       | The EKS cluster and namespace. Only its `accessEntry` can change                                                                    |
| `EcsSettings`            | Turns Container Insights on or off                                                                                                  |
| `UpdatePolicy`           | What happens to running jobs when an update replaces EC2 instances. Fargate has none                                                |
| `Tags`                   | An object, such as `{ team: "data" }`. Deploy removes a tag that isn't in your code                                                 |

Batch only creates enabled environments. To disable one, deploy it first, then set `State: "DISABLED"` and deploy again. Likewise, Batch only accepts `UpdatePolicy` with an update, so it is set by the next deploy after the one that creates the environment.

**Deploy only compares the members of an object that your code sets**, because Batch fills in others. It doesn't notice when someone changes a setting that your code leaves out. It never compares the current number of vCPUs, because Batch changes that all the time.

**Batch can replace EC2 instances when you change their settings**, such as `instanceTypes` or `imageId`, and this can end the jobs on them. Set `UpdatePolicy` to choose how long those jobs can go on.

Plan and deploy refuse these changes:

- A new `ComputeEnvironmentName` or `Type`. The replacement would end the running jobs.
- A change of `ComputeResources.type` from or to Fargate or managed instances, or of `allocationStrategy` from or to `"BEST_FIT"`.
- A change of `spotIamFleetRole`, `capacityOptionType`, `fipsEnabled`, or the EKS cluster or namespace.
- The removal of an optional setting that Batch has no documented way to reset. Set the value that you want instead. You can remove `State`, `UpdatePolicy`, `Tags`, and the `imageId` and `launchTemplate` of `ComputeResources`.

For the first three, declare another environment with a new ID and name, move the queues to it, and then remove the old one.

Before a delete, deploy disables the environment and waits for Batch. It refuses to delete an environment that a queue still uses, and leaves that environment enabled. Batch can't delete a Fargate environment with running jobs, so wait for them or end them first. On EKS, Batch's access entry stays on the cluster after the delete. To remove it, first deploy an `accessEntry` with the `desiredState` `"DISABLED"`.

## Job queue

The output is `JobQueueArn`.

| Parameter                  | Description                                                                                                                                                          |
| :------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JobQueueName`             | Required and fixed. Up to 128 letters, digits, `-` and `_`                                                                                                           |
| `Priority`                 | Required. Among queues that share an environment, the highest number goes first                                                                                      |
| `ComputeEnvironmentOrder`  | Up to 3 environments to try, from the lowest `order`. `computeEnvironment` must be an ARN                                                                            |
| `ServiceEnvironmentOrder`  | The service environments of a queue for other jobs, such as SageMaker training. Use ARNs                                                                             |
| `JobQueueType`             | Fixed. Batch derives it from the environments if you leave it out. Deploy doesn't compare it                                                                         |
| `State`                    | With `"DISABLED"`, the queue takes no new jobs and finishes those that it has. Default `"ENABLED"`                                                                   |
| `SchedulingPolicyArn`      | A [scheduling policy](#scheduling-policy). Without one, jobs start in the order in which they arrive                                                                 |
| `JobStateTimeLimitActions` | When to cancel or end a job that waits too long at the head of the queue. `reason` must be one that Batch knows, such as `"CAPACITY:INSUFFICIENT_INSTANCE_CAPACITY"` |
| `Tags`                     | An object. Deploy removes a tag that isn't in your code                                                                                                              |

**Deleting a queue ends all jobs in it.** Deploy disables the queue, deletes it, and waits until it is gone, which takes about a minute. To let the jobs finish, deploy `State: "DISABLED"` first, and remove the queue once it is empty.

Plan and deploy refuse to replace a queue, because that would end its jobs too. They also refuse to add a scheduling policy to a queue without one, or to remove it, because Batch can't do that. Declare another queue instead, and submit your jobs to it.

## Job definition

Batch can't change a revision of a job definition, except for its tags. When you change anything else, deploy registers a new revision and then deregisters the old one. Jobs that you have already submitted keep the old revision. The outputs are `JobDefinitionArn`, which ends in the number of the revision, and `Revision`.

Submit jobs with the name of the job definition, such as `daily-report`, and they get the latest active revision. A revision that someone else registered under the same name stays as it is.

| Parameter                                                                 | Description                                                                            |
| :------------------------------------------------------------------------ | :------------------------------------------------------------------------------------- |
| `JobDefinitionName`                                                       | Required. Up to 128 letters, digits, `-` and `_`                                       |
| `Type`                                                                    | Required. `"container"`, or `"multinode"` for a job on several instances               |
| `ContainerProperties`, `EcsProperties`, `EksProperties`, `NodeProperties` | What the job runs: one container, several ECS containers, an EKS pod, or several nodes |
| `PlatformCapabilities`                                                    | `["EC2"]`, `["FARGATE"]` or `["MANAGED_INSTANCES"]`. Leave it out for EKS              |
| `Parameters`                                                              | Defaults for placeholders in the command, such as `Ref::day`                           |
| `RetryStrategy`                                                           | How often Batch tries a failed job again, and after which errors                       |
| `Timeout`                                                                 | `attemptDurationSeconds`, after which Batch ends the job. At least 60                  |
| `SchedulingPriority`                                                      | The priority within a share of a queue that has a fair-share policy                    |
| `ConsumableResourceProperties`                                            | The consumable resources that a job needs, such as licenses                            |
| `PropagateTags`                                                           | Whether the ECS task of a job gets the tags                                            |
| `Tags`                                                                    | An object. Deploy changes the tags in place                                            |

Set the size of a container with `resourceRequirements`. Notation doesn't support the old members `vcpus` and `memory`.

Destroying the job definition deregisters its revision. Deploy registers a new one if someone has deregistered it.

If a deploy is interrupted while it registers a revision, the next deploy registers another. The first one stays active, so look for it in AWS Batch and deregister it.

### Secrets

Environment variables and some options can contain secrets, and Notation would store them in its [state](../../core/state.md) as text. So `BatchJobDefinition` refuses these members:

| Member                                                                            | What to use instead                                                                                                               |
| :-------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------- |
| `environment` of a container                                                      | `secrets`, which takes the ARN of a value in Secrets Manager or Parameter Store. You can also set variables when you submit a job |
| `env` of an EKS container                                                         | A `volumes` entry with a Kubernetes `secret`                                                                                      |
| `options` of `logConfiguration`, except `awslogs-*`, `mode` and `max-buffer-size` | `secretOptions`                                                                                                                   |
| `options` of `firelensConfiguration`                                              | Settings in the image of the log router                                                                                           |

**Don't put a secret in `command`, `args`, `Parameters`, labels or annotations.** State contains them as text.

## Scheduling policy

> **`BatchSchedulingPolicy` is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

Without a policy, a queue runs jobs in the order in which they arrive, so one team can fill it for hours. A fair-share policy divides the capacity between shares instead. Each job names its share when you submit it:

```ts [infra/reports.ts]
import { BatchSchedulingPolicy } from "@notation/aws/resources/batch";

export const shares = new BatchSchedulingPolicy("reports:shares", {
  config: {
    Name: "reports",
    FairsharePolicy: {
      shareDecaySeconds: 3600,
      shareDistribution: [
        { shareIdentifier: "finance", weightFactor: 0.5 }, // <- gets twice as much
        { shareIdentifier: "marketing", weightFactor: 1 },
      ],
    },
  },
});
```

Set the output `Arn` as the `SchedulingPolicyArn` of a new [job queue](#job-queue).

| Parameter          | Description                                                                                                                                                                                                                                                             |
| :----------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Name`             | Required. Can't change                                                                                                                                                                                                                                                  |
| `FairsharePolicy`  | `shareDistribution` has the weight of each share, and a lower `weightFactor` gives more capacity. `shareDecaySeconds` is the period over which Batch counts what a share has used, from 600 to 604800. `computeReservation` keeps capacity free for shares without jobs |
| `QuotaSharePolicy` | For a queue with quota shares. Its `idleResourceAssignmentStrategy` is `"FIFO"`                                                                                                                                                                                         |
| `Tags`             | An object. Deploy removes a tag that isn't in your code                                                                                                                                                                                                                 |

Set either `FairsharePolicy` or `QuotaSharePolicy`. Deploy refuses a change from one to the other, and refuses to remove a member after you set it. Batch raises a `shareDecaySeconds` below 600 itself, so deploy refuses such a value.

Deploy looks for a policy with the same name first, and fails if there is one.

## Consumable resource

> **`BatchConsumableResource` is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

A consumable resource makes jobs also wait for something else that is limited, such as the licenses of a program. With these 10 licenses, at most 10 jobs that each need one can run at a time:

```ts [infra/rendering.ts]
import { BatchConsumableResource } from "@notation/aws/resources/batch";

export const licenses = new BatchConsumableResource("licenses", {
  config: {
    ConsumableResourceName: "render-licenses",
    TotalQuantity: 10,
    ResourceType: "REPLENISHABLE",
  },
});
```

Name the resource in `ConsumableResourceProperties` of a [job definition](#job-definition) to make its jobs use it.

| Parameter                | Description                                                                                                                  |
| :----------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| `ConsumableResourceName` | Required. Can't change                                                                                                       |
| `TotalQuantity`          | Required. How much there is in total                                                                                         |
| `ResourceType`           | `"REPLENISHABLE"` if a job gives its share back when it ends, or `"NON_REPLENISHABLE"` if the share is used up. Can't change |
| `Tags`                   | An object with a value for each key                                                                                          |

**Deploy sets the total to the value in your code.** If you add to the total outside Notation, the next deploy takes it back.

Deploy looks for a resource with the same name first, and fails if there is one. If someone else creates it at the same moment, deploy could take it over.

## Permissions

Deploy needs these permissions of `batch`, and `TagResource` and `UntagResource` for tags:

| Class                     | Permissions                                                                                                                                 |
| :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------ |
| `BatchComputeEnvironment` | `CreateComputeEnvironment`, `DescribeComputeEnvironments`, `UpdateComputeEnvironment`, `DeleteComputeEnvironment`, `DescribeJobQueues`      |
| `BatchJobQueue`           | `CreateJobQueue`, `DescribeJobQueues`, `UpdateJobQueue`, `DeleteJobQueue`                                                                   |
| `BatchJobDefinition`      | `RegisterJobDefinition`, `DescribeJobDefinitions`, `DeregisterJobDefinition`                                                                |
| `BatchSchedulingPolicy`   | `CreateSchedulingPolicy`, `DescribeSchedulingPolicies`, `ListSchedulingPolicies`, `UpdateSchedulingPolicy`, `DeleteSchedulingPolicy`        |
| `BatchConsumableResource` | `CreateConsumableResource`, `DescribeConsumableResource`, `ListConsumableResources`, `UpdateConsumableResource`, `DeleteConsumableResource` |

It also needs `iam:PassRole` for each role that your code names. Batch creates its service-linked role with the first compute environment of an account, which needs `iam:CreateServiceLinkedRole`.
