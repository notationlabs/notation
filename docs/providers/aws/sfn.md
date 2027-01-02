# AWS Step Functions

Step Functions runs workflows, such as the steps of an order. It keeps track of each step, and retries the ones that fail.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`StepFunctionsStateMachine`](#state-machine) | A workflow | |
| [`StepFunctionsActivity`](#activity) | A queue of tasks for your own workers | |
| [`StepFunctionsStateMachineVersion`](#version) | A published copy of a workflow that never changes | |
| [`StepFunctionsStateMachineAlias`](#alias) | A name that points to one or two versions | |

Step Functions is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-sfn")
```

Import the classes from `@notation/aws/resources/sfn`.

## State machine

A state machine is a workflow in the [Amazon States Language](https://docs.aws.amazon.com/step-functions/latest/dg/concepts-amazon-states-language.html). Write it as an object in `Definition`. This one waits an hour, then calls a Lambda function to ask the customer for a review:

```ts [infra/reviews.ts]
import { lambda } from "@notation/aws/lambda";
import { StepFunctionsStateMachine } from "@notation/aws/resources/sfn";

const askForReview = lambda({
  id: "ask-for-review",
  code: { type: "file", path: "dist/ask-for-review.js" },
});

export const reviews = new StepFunctionsStateMachine("reviews", {
  config: {
    Name: "shop-reviews",
    RoleArn: "arn:aws:iam::123456789012:role/shop-reviews", // <- a role you made
    Definition: {
      StartAt: "Wait an hour",
      States: {
        "Wait an hour": { Type: "Wait", Seconds: 3600, Next: "Ask" },
        Ask: {
          Type: "Task",
          Resource: askForReview.fn.outputRef("FunctionArn"),
          End: true,
        },
      },
    },
  },
});
```

Step Functions assumes the role in `RoleArn` to run the workflow. Notation doesn't have a resource for this role, so create it outside Notation. Its trust policy must allow `states.amazonaws.com`, and its permissions must allow each step, such as `lambda:InvokeFunction` on the function. **AWS doesn't check that the role exists**, so a wrong role only shows when an execution fails.

Start an execution with the ARN in `reviews.outputRef("StateMachineArn")`.

**Don't put a secret in `Definition`.** Plans show it, and so does AWS to everyone who can read the state machine. Let a task read the secret from a store instead.

### Log the executions

`LoggingConfiguration` sends the events of executions to a CloudWatch log group. Logging is off by default.

```ts [infra/logged.ts]
import { StepFunctionsStateMachine } from "@notation/aws/resources/sfn";

export const payments = new StepFunctionsStateMachine("payments", {
  config: {
    Name: "shop-payments",
    RoleArn: "arn:aws:iam::123456789012:role/shop-payments",
    Definition: { StartAt: "Done", States: { Done: { Type: "Succeed" } } },
    LoggingConfiguration: {
      level: "ERROR",
      includeExecutionData: false, // <- true also logs the input and output
      destinations: [
        {
          cloudWatchLogsLogGroup: {
            logGroupArn:
              "arn:aws:logs:eu-west-2:123456789012:log-group:/shop/payments:*", // <- ends in :*
          },
        },
      ],
    },
  },
});
```

AWS refuses the state machine if its role can't deliver logs. A new permission can take a few seconds to apply, so if the first deploy fails, run it again.

### Change or delete a state machine

Deploy changes a state machine in place. Running executions keep the workflow that they started with. Executions that start within a few seconds of the deploy can still use the old one.

| Change | What happens |
| :--- | :--- |
| `Name` | Deploy creates the new state machine, then deletes the old one. It asks you to approve the loss first. It refuses the change while your code has a [version](#version) or an [alias](#alias) of the state machine |
| `Type` | Deploy refuses it, because AWS can't change the type. Declare a state machine with another ID and name |

**You lose the executions and their history, and all versions and aliases, when you delete a state machine.** Running executions end at their next step. AWS only removes the state machine after they have ended, and deploy waits for that.

Deploy fails if a state machine with the name already exists. It never takes over or deletes a state machine that it didn't create.

### State machine reference

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. 1 to 80 letters, digits, `-` and `_` |
| `Definition` | Required. The workflow as an object, up to 1 MB |
| `RoleArn` | Required. The role that runs the workflow |
| `Type` | `"STANDARD"`, or `"EXPRESS"` for many short runs. Defaults to `"STANDARD"` |
| `LoggingConfiguration` | `{ level: "OFF" }`, or a `level` of `"ALL"`, `"ERROR"` or `"FATAL"` with `includeExecutionData` and one log group. Defaults to `"OFF"` |
| `TracingConfiguration` | `{ enabled: true }` traces executions with X-Ray. Defaults to `false` |
| `EncryptionConfiguration` | The KMS key, as [below](#encryption). Defaults to a key that AWS owns |
| `Tags` | Up to 50 tags as an object. A key can't start with `aws:` |

The output is `StateMachineArn`.

## Activity

An activity hands tasks to workers that you run yourself, such as a program on your own server. A workflow waits at the activity until a worker finishes the task:

```ts [infra/packing.ts]
import { StepFunctionsActivity } from "@notation/aws/resources/sfn";

export const packOrder = new StepFunctionsActivity("pack-order", {
  config: { Name: "shop-pack-order" },
});
```

Use `packOrder.outputRef("ActivityArn")` as the `Resource` of a `Task` in a workflow. Workers poll the same ARN with `GetActivityTask`.

**Workers can't finish the tasks that they hold once you delete the activity**, so deploy asks you to approve the loss first.

A new `Name` replaces the activity. Deploy refuses a change of `EncryptionConfiguration`, because AWS can't change it. Declare an activity with another ID and name instead. Deploy fails if an activity with the name already exists, and never takes it over.

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. 1 to 80 letters, digits, `-` and `_` |
| `EncryptionConfiguration` | The KMS key, as [below](#encryption). Defaults to a key that AWS owns |
| `Tags` | Up to 50 tags as an object. A key can't start with `aws:` |

## Encryption

To encrypt a state machine or an activity with your own KMS key, set both the ARN of the key and the time that a data key is reused, from 60 to 900 seconds:

```ts
EncryptionConfiguration: {
  type: "CUSTOMER_MANAGED_KMS_KEY",
  kmsKeyId: "arn:aws:kms:eu-west-2:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab",
  kmsDataKeyReusePeriodSeconds: 300,
}
```

Use the ARN of the key itself. Notation refuses an alias or a key ID, because AWS returns the ARN and each deploy would see a change.

## Version

A version is a published copy of a state machine. Later changes to the state machine don't change it:

```ts [infra/release.ts]
import { StepFunctionsStateMachineVersion } from "@notation/aws/resources/sfn";
import { reviews } from "./reviews";

export const reviewsV1 = new StepFunctionsStateMachineVersion("reviews-v1", {
  config: {
    StateMachineArn: reviews.outputRef("StateMachineArn"),
    Description: "Asks after an hour",
  },
});
```

A version holds the workflow as it is when deploy creates the version. **Deploy doesn't publish again when the workflow changes.** To publish a change, add a version with a new ID in the same deploy, and keep the old one as long as an alias uses it.

Deploy fails if the current workflow already has a version, because AWS would return that version instead of a new one. It also refuses a change of `StateMachineArn` or `Description`, because [replacing](../../core/reconciliation.md#replacement) the version would delete the published copy.

AWS doesn't delete a version that an alias routes to, also with the weight 0. Running executions of a deleted version continue.

The live test publishes a version, publishes it again after someone deleted it, and destroys it. It doesn't start executions.

| Parameter | Description |
| :--- | :--- |
| `StateMachineArn` | Required. The state machine to publish |
| `Description` | Up to 256 characters |

The output is `StateMachineVersionArn`.

## Alias

An alias is a name for a version, so callers keep one ARN while you release new versions. It can also split new executions between two versions. This one sends 10% of them to `reviewsV2`, a second version that you declare as above:

```ts [infra/live.ts]
import { StepFunctionsStateMachineAlias } from "@notation/aws/resources/sfn";
import { reviewsV1, reviewsV2 } from "./release";

export const live = new StepFunctionsStateMachineAlias("reviews-live", {
  config: {
    Name: "live",
    RoutingConfiguration: [
      {
        stateMachineVersionArn: reviewsV1.outputRef("StateMachineVersionArn"),
        weight: 90,
      },
      {
        stateMachineVersionArn: reviewsV2.outputRef("StateMachineVersionArn"),
        weight: 10,
      },
    ],
  },
});
```

Start executions with the ARN in `live.outputRef("StateMachineAliasArn")`. Just after a change, new executions can still use the old routes.

Deploy fails if the state machine already has an alias with the name. It refuses a change of `Name`, because callers use the alias by its ARN. Declare a second alias with another ID, move the callers to it, and then remove the old one.

The live test changes the description and the weights of two versions. It doesn't start executions.

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. 1 to 80 letters, digits and `_.-`, but not only digits |
| `RoutingConfiguration` | Required. One or two versions of the same state machine, with weights from 0 to 100 that add up to 100 |
| `Description` | Up to 256 characters |

## AWS permissions

Deploy needs these `states` actions for each resource that you use:

| Resource | Actions |
| :--- | :--- |
| State machine | `CreateStateMachine`, `DescribeStateMachine`, `UpdateStateMachine`, `DeleteStateMachine` |
| Activity | `CreateActivity`, `DescribeActivity`, `DeleteActivity` |
| State machine and activity | `ListTagsForResource`, `TagResource`, `UntagResource` |
| Version | `PublishStateMachineVersion`, `ListStateMachineVersions`, `DescribeStateMachine`, `DeleteStateMachineVersion` |
| Alias | `CreateStateMachineAlias`, `DescribeStateMachineAlias`, `UpdateStateMachineAlias`, `DeleteStateMachineAlias` |

A state machine also needs `iam:PassRole` on its role. With your own KMS key, a state machine needs `kms:DescribeKey`, `kms:GenerateDataKey` and `kms:Decrypt` on the key, and an activity needs `kms:DescribeKey`.
