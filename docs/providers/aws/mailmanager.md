# Amazon SES Mail Manager

Mail Manager is the part of Amazon SES that filters and routes email. An ingress point receives an email, a traffic policy decides whether to accept it, and a rule set decides what happens to it.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                         | Manages                                           | Status       |
| :-------------------------------------------- | :------------------------------------------------ | :----------- |
| [`MailManagerIngressPoint`](#ingress-point)   | A server that receives email                      | **Untested** |
| [`MailManagerTrafficPolicy`](#traffic-policy) | Which email to accept                             | **Untested** |
| [`MailManagerRuleSet`](#rule-set)             | What happens to accepted email                    | **Untested** |
| [`MailManagerArchive`](#archive)              | A searchable store of email                       | **Untested** |
| [`MailManagerRelay`](#relay)                  | Another email server to send email to             | **Untested** |
| [`MailManagerAddressList`](#address-list)     | A list of addresses and domains for conditions    | **Untested** |
| [`MailManagerAddonSubscription`](#add-ons)    | A subscription to a security product              | **Untested** |
| [`MailManagerAddonInstance`](#add-ons)        | An instance of the product, for use in conditions | **Untested** |

Mail Manager is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-mailmanager")
```

Import the classes from the path of the service, `@notation/aws/resources/mailmanager`.

## Traffic policy

```ts [infra/mail.ts]
import { MailManagerTrafficPolicy } from "@notation/aws/resources/mailmanager";

export const policy = new MailManagerTrafficPolicy("mail:policy", {
  config: {
    TrafficPolicyName: "office-only",
    DefaultAction: "DENY",
    PolicyStatements: [
      {
        Action: "ALLOW",
        Conditions: [
          {
            IpExpression: {
              Evaluate: { Attribute: "SENDER_IP" },
              Operator: "CIDR_MATCHES",
              Values: ["192.0.2.0/24"],
            },
          },
        ],
      },
    ],
  },
});
```

All conditions of a statement must match. Mail Manager checks the `"DENY"` statements first. If none matches, and `DefaultAction` is `"ALLOW"`, it accepts the email.

## Archive

```ts [infra/mail.ts]
import { MailManagerArchive } from "@notation/aws/resources/mailmanager";

export const archive = new MailManagerArchive("mail:archive", {
  config: {
    ArchiveName: "orders",
    Retention: { RetentionPeriod: "ONE_YEAR" },
  },
});
```

`KmsKeyArn` can't change. AWS allows one change of the retention period each week.

**When you delete an archive, you can't read its email any more, and AWS deletes the email after 30 days.** The retention period doesn't prevent this. Remove the archive from all rules first.

## Relay

```ts [infra/mail.ts]
import { MailManagerRelay } from "@notation/aws/resources/mailmanager";

export const office = new MailManagerRelay("mail:office", {
  config: {
    RelayName: "office",
    ServerName: "smtp.example.com",
    ServerPort: 587,
    Authentication: {
      SecretArn:
        "arn:aws:secretsmanager:eu-west-1:123456789012:secret:smtp-AbCdEf",
    },
  },
});
```

The secret contains the `username` and `password` of the server. SES must be allowed to read it. For a server without a login, use `{ NoAuthentication: {} }`.

## Rule set

This rule set saves every email and then sends it to the office server:

```ts [infra/mail.ts]
import { MailManagerRuleSet } from "@notation/aws/resources/mailmanager";

export const rules = new MailManagerRuleSet("mail:rules", {
  config: {
    RuleSetName: "inbound",
    Rules: [
      {
        Name: "save-and-send",
        Actions: [
          { Archive: { TargetArchive: archive.outputRef("ArchiveId") } },
          { Relay: { Relay: office.outputRef("RelayId") } },
        ],
      },
    ],
  },
});
```

Rules and actions run in order. `Conditions` and `Unless` say to which email a rule applies. Each update sends all rules, so deploy removes a rule that someone added in AWS.

**Notation doesn't support the actions `Bounce` and `Reply`**, because AWS treats the addresses and messages in them as sensitive, and deploy would write them to the state as plain text. Don't put a secret in the value of an `AddHeader` action either, because the state contains it.

## Ingress point

```ts [infra/mail.ts]
import { MailManagerIngressPoint } from "@notation/aws/resources/mailmanager";

export const ingress = new MailManagerIngressPoint("mail:ingress", {
  config: {
    IngressPointName: "inbound",
    Type: "OPEN",
    RuleSetId: rules.outputRef("RuleSetId"),
    TrafficPolicyId: policy.outputRef("TrafficPolicyId"),
  },
});
```

Find the address of the ingress point in the SES console, and use it in the MX record of your domain. After you delete the ingress point, it receives no more email.

With `Type: "AUTH"`, senders must sign in. Store the password in Secrets Manager, and set `IngressPointConfiguration` to `{ SecretArn: "…" }`.

**Notation doesn't support a password in the configuration, or the trust store of an ingress point with mutual TLS (`"MTLS"`).** Deploy would write them to the state as plain text. Create an ingress point with mutual TLS outside Notation.

`Type` and `NetworkConfiguration` can't change. AWS allows a change of `TlsPolicy` only for some kinds of ingress points. Notation doesn't open or close an ingress point. Do that in AWS.

## Address list

```ts [infra/mail.ts]
import { MailManagerAddressList } from "@notation/aws/resources/mailmanager";

export const partners = new MailManagerAddressList("mail:partners", {
  config: { AddressListName: "partners", Tags: { team: "mail" } },
});
```

A new list is empty. Notation doesn't manage its addresses, so add them in AWS. **Deleting the list deletes the addresses too.** Only `Tags` can change.

## Add-ons

```ts [infra/mail.ts]
import {
  MailManagerAddonInstance,
  MailManagerAddonSubscription,
} from "@notation/aws/resources/mailmanager";

export const scanner = new MailManagerAddonSubscription("mail:scanner", {
  config: { AddonName: "TRENDMICRO_VSAPI" },
});

export const scan = new MailManagerAddonInstance("mail:scan", {
  config: {
    AddonSubscriptionId: scanner.outputRef("AddonSubscriptionId"),
  },
});
```

**When deploy creates a subscription, you accept the terms and the price of the add-on.** AWS allows one subscription for each add-on, and one instance for each subscription. Only `Tags` can change.

## Limits

- **AWS refuses to delete a resource that another one uses.** First remove it from the policies, rules and ingress points that use it.
- Names must be unique in the Region, except for rule sets.
- Deploy refuses to remove an optional parameter once it is set, because AWS doesn't document how. Set another value instead.
- Deploy doesn't notice a change of a fixed parameter outside Notation.

## Permissions

The permissions of Mail Manager start with `ses`. Deploy needs `Create`, `Get` and `Delete` for each kind of resource, such as `ses:CreateRuleSet`. Archives, ingress points, relays, rule sets and traffic policies also need `Update`. All of them need `ses:ListTagsForResource`, `ses:TagResource` and `ses:UntagResource`. A rule that names a role also needs `iam:PassRole` for it.
