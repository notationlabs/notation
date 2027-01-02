# AWS SNS

Publish a message once and let Amazon SNS deliver it to every subscriber of a topic. Notation manages standard and FIFO topics with the low-level resource `sns.Topic`, and their subscriptions with [`sns.Subscription`](#subscribe-to-a-topic).

For AWS credential and region setup, see [AWS Overview](./overview.md).

## Declare a topic

Declare a topic with `sns.Topic` from `@notation/aws/resources`, and let a Lambda function publish to it. The function uses `@aws-sdk/client-sns`, so install it if your project doesn't have it:

```sh [Terminal]
@pm.add("@aws-sdk/client-sns")
```

::code-group

```ts [infra/orders.ts]
import { sns } from "@notation/aws/resources";

export const ordersTopic = new sns.Topic("topic:orders", {
  config: {
    DisplayName: "Orders",
    Tags: { team: "shop" },
  },
});
```

```ts [runtime/create-order.ts]
import { PublishCommand, SNSClient } from "@aws-sdk/client-sns";
import { $lambda, type LambdaHandler } from "@notation/aws/lambda";
import { ordersTopic } from "../infra/orders";

const client = new SNSClient();

export const lambda = $lambda({
  id: "create-order",
  env: () => ({ ORDERS_TOPIC_ARN: ordersTopic.outputRef("TopicArn") }),
  policy: () => [
    {
      Effect: "Allow",
      Action: ["sns:Publish"],
      Resource: ordersTopic.outputRef("TopicArn"),
    },
  ],
});

export const handler: LambdaHandler<typeof lambda> = async () => {
  await client.send(
    new PublishCommand({
      TopicArn: lambda.env().ORDERS_TOPIC_ARN,
      Message: JSON.stringify({ orderId: "ord_123" }),
    }),
  );
};
```

::

Deploy generates the topic's name, such as `shop--dev--orders-1a2b3c4d` (see [Physical Names](../../core/physical-names.md)).

## Subscribe to a topic

A subscription names a topic, a protocol and an endpoint. This one calls a Lambda function for each order of 100 or more:

```ts [infra/review.ts]
import { lambda } from "@notation/aws/lambda";
import { lambda as lambdaResources, sns } from "@notation/aws/resources";
import { ordersTopic } from "./orders";

const review = lambda({
  id: "review-order",
  code: { type: "file", path: "dist/review-order.js" },
});

// Without this permission, SNS drops the messages
const permission = new lambdaResources.LambdaPermission("review:permission", {
  config: {
    Action: "lambda:InvokeFunction",
    Principal: "sns.amazonaws.com",
    SourceArn: ordersTopic.outputRef("TopicArn"),
  },
  dependencies: { lambda: review.fn },
});

const subscription = new sns.Subscription("review:orders", {
  config: {
    TopicArn: ordersTopic.outputRef("TopicArn"),
    Protocol: "lambda",
    Endpoint: review.fn.outputRef("FunctionArn"),
    FilterPolicyScope: "MessageBody",
    FilterPolicy: { total: [{ numeric: [">=", 100] }] },
  },
});
subscription.dependOn(permission);
```

`Endpoint` depends on the `Protocol`:

| `Protocol` | `Endpoint` | What it also needs |
| :--- | :--- | :--- |
| `sqs` | The ARN of a queue | An access policy on the queue that lets `sns.amazonaws.com` call `sqs:SendMessage` |
| `lambda` | The ARN of a function | A `LambdaPermission` for `sns.amazonaws.com` |
| `firehose` | The ARN of a delivery stream | `SubscriptionRoleArn`, a role that lets SNS write to the stream |
| `application` | The ARN of a platform endpoint | |
| `sms` | A phone number with a plus sign and digits only, such as `+12065550100` | |
| `email`, `email-json` | An email address | [A confirmation](#email-subscriptions) |

**SNS accepts a subscription without the access that it needs, and then drops its messages.** Notation has no parameter for the access policy of a queue yet, so set that policy with another tool.

The live test uses an SQS queue, and the other protocols only follow the facts about them.

The protocols `http` and `https` are left out. Their URL often contains a password or a token, and Notation would save it as plain text in its state.

### Email subscriptions

SNS first asks the recipient to confirm. Deploy doesn't wait for that. Until then, the output `PendingConfirmation` is `true` and SNS sends no messages.

- You can't delete a subscription that waits for its confirmation. SNS deletes it after 48 hours, so run the command again then.
- Deleting a confirmed subscription loses the confirmation, so deploy and destroy ask you to approve that.

### Change a subscription

Deploy changes the filter, the dead-letter queue and the other optional parameters in place, and puts back what someone changed outside Notation. Keep these points in mind:

- **SNS can take up to 15 minutes to apply a new filter.**
- Deploy sets `FilterPolicy` and `FilterPolicyScope` with separate calls. If you change both, SNS can use the new one with the old one for a short time.
- A change of the topic, protocol or endpoint makes a new subscription before deploy deletes the old one. Messages can arrive at both for a short time.

### Subscriptions that already exist

Deploy refuses an endpoint that the topic already has, so it never takes over or deletes a subscription that it didn't create. If someone else subscribes the endpoint while deploy creates yours, SNS can return theirs, and deploy takes it over.

If a deploy stops while it creates a subscription, the next deploy refuses the endpoint. Delete the subscription in SNS if that deploy made it, then deploy again. If you destroy instead, Notation leaves the subscription in place.

## FIFO topics

Set `FifoTopic: true` to deliver messages in order. Deploy adds `.fifo` to the name:

```ts [infra/ledger.ts]
import { sns } from "@notation/aws/resources";

export const ledgerTopic = new sns.Topic("topic:ledger", {
  config: { FifoTopic: true, ContentBasedDeduplication: true },
});
```

Without `ContentBasedDeduplication`, each message needs a deduplication ID. SNS refuses the setting on a standard topic.

## Change a topic

Deploy changes a topic in place, except for `FifoTopic`. If you remove a parameter from your code, or someone changes one outside Notation, deploy sets it back to your value or its default.

**A change to `FifoTopic` replaces the topic and loses its subscriptions.** The new topic has another ARN. Deploy asks you to approve the loss. It subscribes the `sns.Subscription` resources that use the topic again, and others must subscribe themselves.

## Delete a topic

Deleting a topic also deletes its subscriptions. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss first.

SNS deletes the subscriptions some time after the topic. Deploy and destroy delete each `sns.Subscription` before its topic. **Delete subscriptions that you made with other tools first.** They can still be read for a while after the topic is gone.

SNS refuses to delete a FIFO topic that has a message archive. Notation doesn't turn the archive off, because that deletes the archived messages. Set the topic's `ArchivePolicy` to `{}` in SNS when you no longer need them, and run the command again.

## Topics that already exist

SNS returns an existing topic when it is asked to create one with the same name. Notation checks for the name first and refuses to deploy over an existing topic, so it never takes over or deletes a topic that it didn't create.

If a deploy stops while it creates a topic, Notation can't tell whether it made the topic. The next deploy or destroy stops if a topic with the name exists. Check it in SNS, and delete it only if that deploy created it. Then run the command again (see [Recovery](../../core/recovery.md#unfinished-creates)).

## Encryption

`KmsMasterKeyId` encrypts messages at rest. SNS doesn't check the key when you set it. **If the key doesn't exist or can't be used, the deploy succeeds and publishing fails.** A publisher needs `kms:GenerateDataKey*` and `kms:Decrypt` on the key, besides `sns:Publish`.

## AWS permissions

The identity that deploys needs these actions on `arn:aws:sns:<region>:<account>:<app>--*`:

- `sns:CreateTopic`, `sns:GetTopicAttributes`, `sns:SetTopicAttributes` and `sns:DeleteTopic`
- `sns:ListTagsForResource`, `sns:TagResource` and `sns:UntagResource`
- For subscriptions, `sns:Subscribe`, `sns:ListSubscriptionsByTopic`, `sns:GetSubscriptionAttributes`, `sns:SetSubscriptionAttributes` and `sns:Unsubscribe`. IAM checks all of them against the ARN of the topic

A `firehose` subscription also needs `iam:PassRole` on its role.

## Reference

`sns.Topic` (`aws/sns/Topic`) accepts these config parameters. All of them are optional:

| Parameter | Description |
| :--- | :--- |
| `FifoTopic` | Whether the topic is a FIFO topic. Defaults to `false`. A change replaces the topic |
| `ContentBasedDeduplication` | FIFO only. Whether SNS makes the deduplication ID from the message body. Defaults to `false` |
| `DisplayName` | The sender name in SMS and email notifications, of up to 100 characters. Defaults to `""` |
| `KmsMasterKeyId` | The alias, alias ARN, key ID or key ARN of a KMS key. Defaults to `null`, which means no key |
| `MaximumMessageSize` | The most bytes in a message with its attributes, from `1024` to `1048576`. Defaults to `262144`. A larger value allows only SQS, Lambda and Firehose subscriptions |
| `SignatureVersion` | The hash that signs messages. `"1"` is SHA1 and `"2"` is SHA256. Defaults to `"1"` |
| `TracingConfig` | `"PassThrough"` or `"Active"`, which sends X-Ray traces if an X-Ray resource policy allows SNS. Defaults to `"PassThrough"` |
| `Tags` | Up to 50 tags as an object. A key can't start with `aws:` |

The outputs are `Name` and `TopicArn`.

Notation doesn't manage or compare the access policy, the delivery policy, delivery status logging, the message archive, `FifoThroughputScope` or the data protection policy. Deploy leaves them as they are, but a replaced topic starts without them.

`sns.Subscription` (`aws/sns/Subscription`) accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `TopicArn`, `Protocol`, `Endpoint` | Required. See [Subscribe to a topic](#subscribe-to-a-topic). A change replaces the subscription |
| `FilterPolicy` | An object with the rules that a message must match. Without it, SNS delivers every message |
| `FilterPolicyScope` | `"MessageAttributes"` or `"MessageBody"`. Nested rules need `"MessageBody"`. Defaults to `"MessageAttributes"` |
| `RawMessageDelivery` | For `sqs` and `firehose`. Whether SNS leaves out its JSON envelope. Defaults to `false` |
| `RedrivePolicy` | `{ deadLetterTargetArn }`, the SQS queue for messages that SNS can't deliver. SNS doesn't check that the queue exists |
| `SubscriptionRoleArn` | Required for `firehose`, and refused for the others |

The outputs are `SubscriptionArn` and `PendingConfirmation`. Notation doesn't manage the delivery policy of a subscription or the replay of archived messages.
