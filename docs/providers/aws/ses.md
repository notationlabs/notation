# Amazon SES (version 1)

Version 1 of the Amazon SES API is the one that receives email. Notation manages the rules and filters for incoming email, and the templates of this version. For other parts of SES, use the [resources of version 2](./sesv2.md).

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage that doesn't handle production email first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                              | Manages                                             | Status       |
| :------------------------------------------------- | :-------------------------------------------------- | :----------- |
| [`SESReceiptRule`](#receipt-rule)                  | What SES does with an incoming email                | **Untested** |
| [`SESReceiptFilter`](#receipt-filter)              | IP addresses that can or can't send you email       | **Untested** |
| [`SESEmailTemplate`](#templates)                   | The subject and body of an email                    | **Untested** |
| [`SESCustomVerificationEmailTemplate`](#templates) | The email that asks someone to verify their address | **Untested** |

Version 1 of SES is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-ses")
```

Import the classes from the path of the service, `@notation/aws/resources/ses`.

Version 2 of the API has a resource for [email identities](./sesv2.md#email-identity). Notation doesn't manage receipt rule sets. Create the rule set outside Notation and make it active. Names are fixed, and deploy fails if the name already exists.

## Receipt rule

This rule saves the email for one address in an S3 bucket:

```ts [infra/inbox.ts]
import { SESReceiptRule } from "@notation/aws/resources/ses";

export const orders = new SESReceiptRule("inbox:orders", {
  config: {
    RuleSetName: "shop",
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

Deploy refuses to remove a parameter that was set. Set the value that you want instead. An update can reset settings that your code leaves out.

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
