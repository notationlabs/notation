# EventBridge Pipes

A pipe takes events from a queue, a stream or a broker, and sends them to one target. It can filter the events, and change them on the way, so you don't need a Lambda function just to pass them on.

| Class                                    | Manages                                                  |
| :--------------------------------------- | :------------------------------------------------------- |
| [`EventBridgePipesPipe`](#create-a-pipe) | A pipe, with its filter, enrichment, target and its logs |

EventBridge Pipes is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-pipes")
```

## Create a pipe

Import the class from the path of the service, `@notation/aws/resources/pipes`. This pipe sends the paid orders of a queue to a Step Functions state machine:

```ts [infra/orders.ts]
import { EventBridgePipesPipe } from "@notation/aws/resources/pipes";

export const paidOrders = new EventBridgePipesPipe("paid-orders", {
  config: {
    Name: "shop-paid-orders",
    Source: "arn:aws:sqs:eu-west-1:123456789012:orders",
    SourceParameters: {
      FilterCriteria: {
        Filters: [{ Pattern: JSON.stringify({ body: { paid: [true] } }) }],
      },
      SqsQueueParameters: { BatchSize: 5 },
    },
    Target: "arn:aws:states:eu-west-1:123456789012:stateMachine:ship",
    TargetParameters: {
      InputTemplate: '{ "order": <$.body.id> }',
      StepFunctionStateMachineParameters: { InvocationType: "FIRE_AND_FORGET" },
    },
    RoleArn: "arn:aws:iam::123456789012:role/shop-pipe",
    Tags: { team: "shop" },
  },
});
```

**Pipes removes a message that doesn't match the filter from the queue.** The output is `Arn`.

Set only the parameters that belong to your source and target. AWS refuses the others. A stream needs its parameters with a `StartingPosition`, and a Standard state machine needs `FIRE_AND_FORGET`.

## The role of the pipe

The role must trust `pipes.amazonaws.com`. It needs permission to read the source, such as `sqs:ReceiveMessage`, `sqs:DeleteMessage` and `sqs:GetQueueAttributes`, and to call the enrichment and the target. If its policy is in the same deploy, add it to the `dependencies` of the pipe, so that the policy exists first.

**Pipes doesn't check that the target exists or that the role can call it.** Deploy succeeds, and the events stay in the source. Send a test event after the first deploy.

## Changes

Pipes needs a minute or two for each change, and up to 10 minutes to create a pipe for a broker. Deploy waits for it. If Pipes can't start the pipe, deploy fails with its reason. Fix the cause and deploy again, which sends the settings again.

- **Deploy refuses to replace a pipe.** A new one would miss events, or read a stream again from its start. So `Name`, `Source` and the starting position, topic or queue of a source can't change. To change one, declare a second pipe with another resource ID and name, and remove the first one once the new one runs.
- Deploy compares only the settings in your code. If someone sets another one in AWS, the plan doesn't show it, and an update keeps it. This includes `DesiredState`: without it, a pipe that someone stopped stays stopped.
- You can change a `BatchSize`, but not remove it, because Pipes keeps the old one. The same applies to `IncludeExecutionData`, which adds the content of your events to the logs. Set the `Level` to `OFF` to stop the logs.
- Deploy refuses to remove a setting of a Kafka or MQ source, because it isn't known whether Pipes removes it.
- If you remove `LogConfiguration`, deploy sets its level to `OFF`. If you remove `DesiredState`, deploy starts the pipe.

**Destroying a pipe loses its position in the source stream.** A new pipe starts at its `StartingPosition`. Messages in a queue stay there. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss first.

Deploy fails if the name already exists, and never takes over a pipe. If a deploy stops while it creates one, delete that pipe and deploy again.

## Secrets

The state holds most settings as text, and Pipes returns all of them to anyone who can read the pipe. So deploy refuses a credential in the config.

- A broker takes the ARN of a secret in Secrets Manager. Deploy refuses anything else in `Credentials`, `ServerRootCaCertificate` and `SecretManagerArn`.
- For an API that needs a key, use an API destination of EventBridge, whose connection has the key.
- The state has only a hash of the values in `HeaderParameters` and `QueryStringParameters`, and of the environment variables of an ECS task or a Batch job.
- Don't put a secret into an `InputTemplate`, a `Command` or `Sqls`.

## AWS permissions

The identity that deploys needs these actions:

| For                     | Actions                                                                                                                                                      |
| :---------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Each pipe               | `pipes:CreatePipe`, `pipes:DescribePipe`, `pipes:UpdatePipe`, `pipes:DeletePipe`, `pipes:TagResource`, `pipes:UntagResource`, and `iam:PassRole` on the role |
| `LogConfiguration`      | `logs:CreateLogDelivery`, `logs:GetLogDelivery`, `logs:DeleteLogDelivery`                                                                                    |
| Logs in CloudWatch Logs | `logs:PutResourcePolicy`, `logs:DescribeLogGroups`, `logs:DescribeResourcePolicies`                                                                          |
| Logs in S3              | `s3:GetBucketPolicy`, `s3:PutBucketPolicy`                                                                                                                   |
| Logs in Firehose        | `firehose:TagDeliveryStream`, `iam:CreateServiceLinkedRole`                                                                                                  |
| `KmsKeyIdentifier`      | `kms:DescribeKey`, `kms:GenerateDataKey` and `kms:Decrypt` on the key, which the role of the pipe needs too                                                  |
