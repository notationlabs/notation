# AWS SNS

Publish a message once and let Amazon SNS deliver it to every subscriber of a topic. Notation manages standard and FIFO topics with the low-level resource `sns.Topic`, and their subscriptions with [`sns.Subscription`](#subscribe-to-a-topic). `sns.TopicPermission` lets [other AWS accounts](#let-other-accounts-use-a-topic) use a topic, and `sns.PlatformApplication` sends [push notifications](#push-notifications) to mobile apps.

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

## Let other accounts use a topic

The access policy of a topic is a list of statements that say who can use it. `sns.TopicPermission` adds one statement and leaves the others alone. This lets another account publish orders:

```ts [infra/orders.ts]
new sns.TopicPermission("topic-permission:partner", {
  config: {
    TopicArn: ordersTopic.outputRef("TopicArn"),
    Label: "partner",
    AWSAccountId: ["210987654321"],
    ActionName: ["Publish"],
  },
});
```

The other account also needs an IAM policy of its own that allows the action on your topic.

- **`AWSAccountId` takes only account IDs of 12 digits.** SNS also accepts `*`, but Notation refuses it, because it opens the topic to everyone.
- **The accounts lose their access for a moment when you change the accounts or the actions.** SNS can't change a statement, so deploy removes it and adds the new one. If SNS refuses the new one, deploy adds the old one again. If that fails too, the error says so, and the accounts have no access until you deploy again.
- `TopicArn` and `Label` are fixed. Deploy refuses to change them, because [replacing](../../core/reconciliation.md#replacement) the permission would take the access away. Declare a second permission with another ID, deploy, and then remove the old one.
- **Deploy also refuses to replace the topic while your code has a permission for it**, for example when you change `FifoTopic`. Remove the permissions first. The accounts lose their access until you add them again.
- Deploy refuses a label that the policy already has. If someone else adds the same label with the same accounts and actions in the moment between that check and the create, deploy takes the statement over.
- SNS never removes the last statement of a policy. Deploy and destroy then fail and keep it. A new topic has a statement for its own account, so this only happens if someone removed that one.
- If someone adds a condition to the statement, or changes its effect, deploy writes the statement again.

The live test gives the access to its own account. It doesn't test that another account can use the topic.

Notation can't add a statement for an AWS service, such as the one with which S3 publishes its events. Use another tool for those.

## Push notifications

> **`PlatformApplication` is Untested.** No test of Notation runs it against SNS. Try it on a stage without production devices first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

A platform application holds the credentials with which SNS sends push notifications to one mobile app, through a push service such as Apple's or Google's. Your app then registers each device as an endpoint of the application.

This one uses a signing key of Apple. Set the environment variables `APPLE_KEY_ID` and `APPLE_SIGNING_KEY` before you deploy:

```ts [infra/push.ts]
import { sns } from "@notation/aws/resources";
import { sources } from "@notation/std/resources";

const keyId = new sources.Env("apple-key-id", {
  config: { key: "APPLE_KEY_ID" },
});
const signingKey = new sources.Env("apple-signing-key", {
  config: { key: "APPLE_SIGNING_KEY" },
});

export const push = new sns.PlatformApplication("push:ios", {
  config: {
    Platform: "APNS",
    PlatformPrincipal: keyId.credentials.value, // <- stays out of state
    PlatformCredential: signingKey.credentials.value,
    ApplePlatformTeamID: "A1B2C3D4E5",
    ApplePlatformBundleID: "com.example.shop",
  },
});
```

The output `PlatformApplicationArn` is what your app needs to register a device with `CreatePlatformEndpoint`.

What the two credentials hold depends on the `Platform`:

| `Platform` | `PlatformPrincipal` | `PlatformCredential` |
| :--- | :--- | :--- |
| `APNS`, `APNS_SANDBOX` with a signing key | The ID of the key | The signing key. Also set `ApplePlatformTeamID` and `ApplePlatformBundleID` |
| `APNS`, `APNS_SANDBOX` with a certificate | The certificate, as PEM | Its private key |
| `GCM`, which is Firebase Cloud Messaging | Leave it out | The service account key, as JSON |
| `ADM`, `BAIDU`, `WNS` | The client ID, the API key or the package security identifier | The secret that goes with it |

**Deploy refuses a plain string for either of them**, because it would end up in the state. Use a [credential source](../../core/secrets.md#external-sources). SNS never returns them, so deploy can't see that someone changed them outside Notation.

- **Give both sources a new version in the same deploy to change the credentials**, such as with a new `version`. SNS takes the two credentials and the Apple IDs only together, and deploy has the value of a credential only when it is new. Otherwise, the deploy fails before it changes anything.
- An Apple certificate expires after a year, and the application then stops sending. A signing key doesn't expire.
- SNS turns an application on again when its credentials change. If `Enabled` is `false`, deploy turns it off right after, so the application is on for a moment.
- **Deleting an application also deletes its endpoints, and every device must register again.** Deploy and destroy ask you to approve the loss first. `Platform` is fixed.

Deploy refuses a name that an application of the same platform already has. If a deploy stops while it creates an application, Notation can't tell whether it made it. The next deploy or destroy then stops. Check the application in SNS, delete it only if that deploy created it, and run the command again.

Notation leaves out the platform `MPNS`, which SNS no longer accepts, and the event `EventDeliveryAttemptFailure`. It doesn't manage the endpoints.

## Encryption

`KmsMasterKeyId` encrypts messages at rest. SNS doesn't check the key when you set it. **If the key doesn't exist or can't be used, the deploy succeeds and publishing fails.** A publisher needs `kms:GenerateDataKey*` and `kms:Decrypt` on the key, besides `sns:Publish`.

## AWS permissions

The identity that deploys needs these actions on `arn:aws:sns:<region>:<account>:<app>--*`:

- `sns:CreateTopic`, `sns:GetTopicAttributes`, `sns:SetTopicAttributes` and `sns:DeleteTopic`
- `sns:ListTagsForResource`, `sns:TagResource` and `sns:UntagResource`
- For subscriptions, `sns:Subscribe`, `sns:ListSubscriptionsByTopic`, `sns:GetSubscriptionAttributes`, `sns:SetSubscriptionAttributes` and `sns:Unsubscribe`. IAM checks all of them against the ARN of the topic
- For a `TopicPermission`, `sns:AddPermission` and `sns:RemovePermission`, and `sns:GetTopicAttributes`

A `firehose` subscription also needs `iam:PassRole` on its role.

A `PlatformApplication` needs `sns:CreatePlatformApplication`, `sns:GetPlatformApplicationAttributes`, `sns:SetPlatformApplicationAttributes` and `sns:DeletePlatformApplication`, on `arn:aws:sns:<region>:<account>:app/*`. If it has a feedback role, it also needs `iam:PassRole` on that role.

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

`Topic` doesn't manage or compare the access policy, which [`TopicPermission`](#let-other-accounts-use-a-topic) can add statements to. Notation also doesn't manage the delivery policy, delivery status logging, the message archive, `FifoThroughputScope` or the data protection policy. Deploy leaves them as they are, but a replaced topic starts without them.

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

`sns.TopicPermission` (`aws/sns/TopicPermission`) requires all of its config parameters:

| Parameter | Description |
| :--- | :--- |
| `TopicArn` | The ARN of the topic. It can't change |
| `Label` | The name of the statement, which the policy has as its `Sid`. It can't change |
| `AWSAccountId` | A list of account IDs |
| `ActionName` | A list of actions without `sns:`, such as `"Publish"` or `"Subscribe"` |

`sns.PlatformApplication` (`aws/sns/PlatformApplication`) is **Untested** and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `Platform`, `PlatformCredential` | Required. See [Push notifications](#push-notifications). `Platform` can't change |
| `PlatformPrincipal` | Required, except for `GCM`, which has none |
| `ApplePlatformTeamID`, `ApplePlatformBundleID` | Only for a signing key of Apple, which needs both. Remove both when you change to a certificate |
| `Enabled` | Whether SNS sends notifications. Defaults to `true` |
| `EventEndpointCreated`, `EventEndpointUpdated`, `EventEndpointDeleted`, `EventDeliveryFailure` | The ARN of the topic that gets the event. Defaults to `null`, which means none |
| `SuccessFeedbackRoleArn`, `FailureFeedbackRoleArn` | The IAM role with which SNS writes deliveries to CloudWatch Logs. Defaults to `null`, which means none |
| `SuccessFeedbackSampleRate` | The percentage of successful deliveries to log, from `0` to `100`. Once set, it can change but not be removed |

The output is `PlatformApplicationArn`.
