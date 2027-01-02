# Amazon SES (version 1)

Version 1 of the Amazon SES API is the one that receives email. Notation manages the rules and filters for incoming email, and the configuration sets and templates of this version. For other parts of SES, use the [resources of version 2](./sesv2.md).

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage that doesn't handle production email first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                       | Manages                                               | Status       |
| :---------------------------------------------------------- | :---------------------------------------------------- | :----------- |
| [`SESReceiptRuleSet`](#receipt-rule-set)                    | A list of receipt rules                               | **Untested** |
| [`SESActiveReceiptRuleSet`](#active-receipt-rule-set)       | Which rule set handles the incoming email of a Region | **Untested** |
| [`SESReceiptRule`](#receipt-rule)                           | What SES does with an incoming email                  | **Untested** |
| [`SESReceiptFilter`](#receipt-filter)                       | IP addresses that can or can't send you email         | **Untested** |
| [`SESConfigurationSet`](#configuration-set)                 | Settings for the emails that you send with its name   | **Untested** |
| [`SESConfigurationSetEventDestination`](#event-destination) | Where SES reports what happens to those emails        | **Untested** |
| [`SESEmailTemplate`](#templates)                            | The subject and body of an email                      | **Untested** |
| [`SESCustomVerificationEmailTemplate`](#templates)          | The email that asks someone to verify their address   | **Untested** |

Version 1 of SES is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-ses")
```

Import the classes from the path of the service, `@notation/aws/resources/ses`.

Version 2 of the API has a resource for [email identities](./sesv2.md#email-identity). Names are fixed, and deploy fails if the name already exists.

## Receipt rule set

A receipt rule set is a list of [receipt rules](#receipt-rule). It only has a name:

```ts [infra/inbox.ts]
import { SESReceiptRuleSet } from "@notation/aws/resources/ses";

export const shopRules = new SESReceiptRuleSet("inbox:rules", {
  config: { Name: "shop" },
});
```

**If you delete a rule set, you lose all of its rules**, also those that someone added outside Notation. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve that first. SES refuses to delete the rule set that is active.

Notation can't copy another rule set. `After` in a rule sets the order of the rules.

## Active receipt rule set

SES handles the incoming email of a Region with one rule set, the active one. The other rule sets do nothing. This makes the rule set `shop` active:

```ts [infra/inbox.ts]
import { SESActiveReceiptRuleSet } from "@notation/aws/resources/ses";

export const activeRules = new SESActiveReceiptRuleSet("inbox:active", {
  config: { RuleSetName: shopRules.outputRef("Name") },
});
```

Declare it once for each account and Region.

**A new active rule set stops the rules of the one before.** So deploy fails if a rule set is already active. If yours can take its place, name the active one in `Replaces`:

```ts [infra/inbox.ts]
export const activeRules = new SESActiveReceiptRuleSet("inbox:active", {
  config: {
    RuleSetName: shopRules.outputRef("Name"),
    Replaces: "old-shop", // <- the rule set that is active now
  },
});
```

Deploy only reads `Replaces` when it creates the resource, so you can remove it afterwards. If a deploy stops while it makes the rule set active, set `Replaces` to the name of your own rule set.

After that, deploy makes your rule set active again if someone activates another one.

**A delete turns off the receiving of email in the Region.** It doesn't activate the rule set from before. Deploy and destroy ask you to approve that first. If someone else has made another rule set active, the delete leaves it active.

## Receipt rule

This rule saves the email for one address in an S3 bucket:

```ts [infra/inbox.ts]
import { SESReceiptRule } from "@notation/aws/resources/ses";

export const orders = new SESReceiptRule("inbox:orders", {
  config: {
    RuleSetName: shopRules.outputRef("Name"),
    Name: "orders",
    Enabled: true,
    TlsPolicy: "Require",
    Recipients: ["orders@example.com"],
    Actions: [
      { S3Action: { BucketName: "shop-inbox", ObjectKeyPrefix: "orders/" } },
    ],
  },
});
```

Allow SES to write to the bucket in the policy of the bucket. In the same way, a rule needs permission to call a function or publish to a topic.

**A rule without `Recipients` matches every address of your verified domains.** SES runs the actions in order.

`After` is the name of the rule that comes before this one. Without it, a new rule is the first of its set. Deploy can't see the position, so it doesn't notice if someone moves the rule.

Deploy refuses to remove a parameter that was set. Set the value that you want instead. An update keeps the settings that your code leaves out.

After a delete, SES no longer runs these actions for incoming email. Email that was already saved stays.

## Receipt filter

```ts [infra/inbox.ts]
import { SESReceiptFilter } from "@notation/aws/resources/ses";

export const blocked = new SESReceiptFilter("inbox:blocked", {
  config: {
    Name: "block-test-network",
    IpFilter: { Policy: "Block", Cidr: "192.0.2.0/24" },
  },
});
```

AWS can't change a filter. To change the addresses, declare a filter with another ID and name, and then remove the old one. An account can have 100 filters in a Region.

## Configuration set

A configuration set is a group of settings. An email gets them if your app sends it with the name of the set. This one refuses to deliver email without encryption, and measures bounces and complaints:

```ts [infra/email.ts]
import { SESConfigurationSet } from "@notation/aws/resources/ses";

export const orderEmails = new SESConfigurationSet("email:orders", {
  config: {
    Name: "shop-orders",
    DeliveryOptions: { TlsPolicy: "Require" },
    ReputationOptions: { ReputationMetricsEnabled: true },
  },
});
```

Versions 1 and 2 of the API share their configuration sets. **Declare each set with only one version of the resources**, either this one or [`SESv2ConfigurationSet`](./sesv2.md#configuration-set), which has more settings.

Deploy sets back each setting that your code has. It doesn't look at the others.

- **Someone can turn off `SendingEnabled` to stop a problem.** If your code has `SendingEnabled: true`, the next deploy turns sending on again. Leave it out if deploy shouldn't do that. SES starts the reputation metrics of the set again when sending is turned on.
- Deploy refuses to remove a setting that was set. Set the value that you want instead.

**If you delete a set, you lose its event destinations and its tracking domain**, also those from outside Notation. Deploy and destroy ask you to approve that first. Your app can't send email with the name of the set any more.

Notation doesn't manage the tracking domain here. An update keeps it.

## Event destination

An event destination tells you what happens to the emails of a configuration set. This one publishes each bounce and complaint to an SNS topic:

```ts [infra/email.ts]
import { SESConfigurationSetEventDestination } from "@notation/aws/resources/ses";

export const problems = new SESConfigurationSetEventDestination(
  "email:problems",
  {
    config: {
      ConfigurationSetName: orderEmails.outputRef("Name"),
      Name: "problems",
      Enabled: true, // <- SES sends no events without it
      MatchingEventTypes: ["bounce", "complaint"],
      SNSDestination: {
        TopicARN: "arn:aws:sns:eu-west-1:123456789012:email-problems",
      },
    },
  },
);
```

Set exactly one of `SNSDestination`, `CloudWatchDestination` and `KinesisFirehoseDestination`. Allow SES to publish to the topic in the policy of the topic. Firehose needs a role that SES can assume.

Deploy can change everything except the two names, also the kind of destination.

## Templates

`SESEmailTemplate` is an email with placeholders that your app fills in:

```ts [infra/email.ts]
import { SESEmailTemplate } from "@notation/aws/resources/ses";

export const receipt = new SESEmailTemplate("email:receipt", {
  config: {
    TemplateName: "shop-receipt",
    SubjectPart: "Your order {{orderId}}",
    TextPart: "Hello {{name}}, thank you for your order.",
  },
});
```

`SESCustomVerificationEmailTemplate` is the email that SES sends to an address that you want to verify:

```ts [infra/email.ts]
import { SESCustomVerificationEmailTemplate } from "@notation/aws/resources/ses";

export const verify = new SESCustomVerificationEmailTemplate("email:verify", {
  config: {
    TemplateName: "shop-verify",
    FromEmailAddress: "hello@example.com",
    TemplateSubject: "Confirm your address",
    TemplateContent: "<p>Follow the link to confirm your address.</p>",
    SuccessRedirectionURL: "https://example.com/verified",
    FailureRedirectionURL: "https://example.com/not-verified",
  },
});
```

**Declare each template with only one version of the resources**, either these or those of `sesv2`. Your app can't send email with a template after a delete.

## Reference

A **fixed** parameter can't change after the resource is created. Deploy refuses the change, and doesn't see one that was made outside your code.

### `SESReceiptRuleSet`

| Parameter | Description                                                                                |
| :-------- | :----------------------------------------------------------------------------------------- |
| `Name`    | Required, fixed. 1 to 64 letters, digits, `_` and `-`, with a letter or digit at both ends |

Deploy needs the permissions `CreateReceiptRuleSet`, `DescribeReceiptRuleSet` and `DeleteReceiptRuleSet` of `ses`.

### `SESActiveReceiptRuleSet`

| Parameter     | Description                                                                      |
| :------------ | :------------------------------------------------------------------------------- |
| `RuleSetName` | Required. The rule set that handles the incoming email                           |
| `Replaces`    | The rule set that is active before the create, and that yours takes the place of |

The output is `Region`. Deploy needs the permissions `DescribeActiveReceiptRuleSet` and `SetActiveReceiptRuleSet` of `ses`.

### `SESReceiptRule`

| Parameter     | Description                                                                                                                                                            |
| :------------ | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RuleSetName` | Required, fixed                                                                                                                                                        |
| `Name`        | Required, fixed. 1 to 64 letters, digits and `_-.`                                                                                                                     |
| `After`       | The rule that comes before this one                                                                                                                                    |
| `Enabled`     | Whether the rule is active. SES uses `false` if you leave it out                                                                                                       |
| `TlsPolicy`   | `"Require"` refuses email without encryption. The default is `"Optional"`                                                                                              |
| `Recipients`  | Up to 500 addresses and domains                                                                                                                                        |
| `Actions`     | Up to 10 actions. Each entry has one of `S3Action`, `SNSAction`, `LambdaAction`, `BounceAction`, `AddHeaderAction`, `ConnectAction`, `WorkmailAction` and `StopAction` |
| `ScanEnabled` | Whether SES looks for spam and viruses                                                                                                                                 |

Deploy needs the permissions `CreateReceiptRule`, `DescribeReceiptRule`, `UpdateReceiptRule`, `SetReceiptRulePosition` and `DeleteReceiptRule` of `ses`, and `iam:PassRole` for a role in an action.

### `SESReceiptFilter`

| Parameter  | Description                                                                                 |
| :--------- | :------------------------------------------------------------------------------------------ |
| `Name`     | Required, fixed. 1 to 64 letters, digits, `_` and `-`                                       |
| `IpFilter` | Required, fixed. `Policy` is `"Block"` or `"Allow"`, and `Cidr` is an IP address or a range |

Deploy needs the permissions `CreateReceiptFilter`, `ListReceiptFilters` and `DeleteReceiptFilter` of `ses`.

### `SESConfigurationSet`

| Parameter           | Description                                                                                 |
| :------------------ | :------------------------------------------------------------------------------------------ |
| `Name`              | Required, fixed. 1 to 64 letters, digits, `_` and `-`                                       |
| `DeliveryOptions`   | `TlsPolicy` is `"Require"` or `"Optional"`. SES uses `"Optional"` if you leave it out       |
| `ReputationOptions` | `SendingEnabled` is `true` in a new set. `ReputationMetricsEnabled` is `false` in a new set |

Deploy needs the permissions `CreateConfigurationSet`, `DescribeConfigurationSet`, `PutConfigurationSetDeliveryOptions`, `UpdateConfigurationSetReputationMetricsEnabled`, `UpdateConfigurationSetSendingEnabled` and `DeleteConfigurationSet` of `ses`.

### `SESConfigurationSetEventDestination`

| Parameter                    | Description                                                                                                             |
| :--------------------------- | :---------------------------------------------------------------------------------------------------------------------- |
| `ConfigurationSetName`       | Required, fixed                                                                                                         |
| `Name`                       | Required, fixed. 1 to 64 letters, digits, `_` and `-`                                                                   |
| `Enabled`                    | Whether SES sends the events. Defaults to `false`                                                                       |
| `MatchingEventTypes`         | Required. The events, such as `"send"`, `"delivery"`, `"bounce"`, `"complaint"` or `"open"`                             |
| `SNSDestination`             | `TopicARN`                                                                                                              |
| `CloudWatchDestination`      | Up to 10 `DimensionConfigurations`, each with a `DimensionName`, a `DimensionValueSource` and a `DefaultDimensionValue` |
| `KinesisFirehoseDestination` | `IAMRoleARN` and `DeliveryStreamARN`                                                                                    |

Deploy needs the permissions `CreateConfigurationSetEventDestination`, `DescribeConfigurationSet`, `UpdateConfigurationSetEventDestination` and `DeleteConfigurationSetEventDestination` of `ses`, and `iam:PassRole` for the role of Firehose.

### `SESEmailTemplate`

| Parameter      | Description                                     |
| :------------- | :---------------------------------------------- |
| `TemplateName` | Required, fixed                                 |
| `SubjectPart`  | The subject. Once set, it can't be removed      |
| `TextPart`     | The body as text. Once set, it can't be removed |
| `HtmlPart`     | The body as HTML. Once set, it can't be removed |

Deploy needs the permissions `CreateTemplate`, `GetTemplate`, `UpdateTemplate` and `DeleteTemplate` of `ses`.

### `SESCustomVerificationEmailTemplate`

| Parameter               | Description                                          |
| :---------------------- | :--------------------------------------------------- |
| `TemplateName`          | Required, fixed                                      |
| `FromEmailAddress`      | Required. A verified address, without a display name |
| `TemplateSubject`       | Required                                             |
| `TemplateContent`       | Required. The HTML of the email                      |
| `SuccessRedirectionURL` | Required. Where people go after they confirm         |
| `FailureRedirectionURL` | Required. Where people go if the confirmation fails  |

Deploy needs the permissions `CreateCustomVerificationEmailTemplate`, `GetCustomVerificationEmailTemplate`, `UpdateCustomVerificationEmailTemplate` and `DeleteCustomVerificationEmailTemplate` of `ses`.
