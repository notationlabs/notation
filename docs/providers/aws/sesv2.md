# Amazon SES

Amazon Simple Email Service (SES) sends email for your app. These resources manage the domains that you send from, the templates of the email, the lists of people who get it, and how SES sends it and reports on it. They use version 2 of the SES API.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage that doesn't send production email first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`SESv2EmailIdentity`](#email-identity) | A domain or an address that you send from | **Untested** |
| [`SESv2EmailIdentityPolicy`](#email-identity-policy) | Who else can send from it | **Untested** |
| [`SESv2EmailTemplate`](#email-template) | The subject and body of an email | **Untested** |
| [`SESv2CustomVerificationEmailTemplate`](#custom-verification-email-template) | The email that asks someone to verify their address | **Untested** |
| [`SESv2ContactList`](#contact-list) | A list of recipients and the topics they can choose | **Untested** |
| [`SESv2ConfigurationSet`](#configuration-set) | The settings of the email that names it | **Untested** |
| [`SESv2ConfigurationSetEventDestination`](#event-destination) | Where SES reports deliveries, bounces and complaints | **Untested** |
| [`SESv2TenantResourceAssociation`](#tenant-resource-association) | What a tenant can use to send email | **Untested** |
| [`SESv2DedicatedIpPool`](#dedicated-ip-pool) | A group of IP addresses that only you send from | **Untested** |
| [`SESv2SuppressedDestination`](#suppressed-destination) | An address that SES sends nothing to | **Untested** |
| [`SESv2MultiRegionEndpoint`](#multi-region-endpoint) | An endpoint that sends from two AWS Regions | **Untested** |

SES is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-sesv2")
```

Notation doesn't manage tenants or the contacts in a list. Create them outside Notation and use their names in your code.

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/sesv2`.

- **Names are fixed.** Deploy refuses a change of a name, and fails if the name already exists in the account and region.
- **Notation only manages the tags of an email identity and a configuration set.** Tags that you add to the other resources in AWS stay as they are.

## Email identity

An email identity is a domain or an email address that you send from. SES sends nothing from it until you prove that it is yours. This declares a domain:

```ts [infra/email.ts]
import { SESv2EmailIdentity } from "@notation/aws/resources/sesv2";

export const domain = new SESv2EmailIdentity("email:domain", {
  config: {
    EmailIdentity: "example.com",
    NextSigningKeyLength: "RSA_2048_BIT",
    Tags: { team: "shop" },
  },
});
```

SES makes the keys with which it signs your email (DKIM), and finds the public keys through three CNAME records. **Deploy doesn't wait for the verification, because you have to publish the records first.** Each text in the output `DkimTokens` makes one record, whose value ends with the output `SigningHostedZone`:

| Name | Value |
| :--- | :--- |
| `<token>._domainkey.example.com` | `<token>.<SigningHostedZone>` |

SES also shows the records of your domain in its console. Once it finds them, which can take up to 72 hours, the output `VerifiedForSendingStatus` is `true`. For an email address, SES sends an email with a link instead, and someone has to follow it.

These parameters are optional:

| Parameter | Description |
| :--- | :--- |
| `NextSigningKeyLength` | The length of the DKIM keys that SES makes, `"RSA_1024_BIT"` or `"RSA_2048_BIT"` |
| `DomainSigningSelector`, `DomainSigningPrivateKey` | A DKIM key of your own, in place of the ones that SES makes. Publish the public key at `<selector>._domainkey.<domain>` |
| `SigningEnabled` | Whether SES signs your email with DKIM |
| `ConfigurationSetName` | The configuration set for email that names no other |
| `FeedbackForwardingStatus` | Whether SES forwards bounces and complaints by email. Before you turn it off, send these events to an [event destination](#event-destination) |
| `MailFromAttributes` | `MailFromDomain`, a subdomain that receiving servers see as the sender, and `BehaviorOnMxFailure`, which is `"USE_DEFAULT_VALUE"` or `"REJECT_MESSAGE"`. The subdomain needs the MX record of SES |
| `Tags` | All the tags of the identity. Deploy removes a tag that someone else added |

- **Deploy leaves a setting alone that your code never had.** AWS doesn't document how to remove a setting, so deploy refuses to remove one from your code. Set the value that you want instead.
- **`DomainSigningPrivateKey` must be a credential.** Deploy refuses a plain string, because it would end up in the state. Use a [credential source](../../core/secrets.md#external-sources), with the key in base64 and without the lines around it. To change the selector, give the source a new version in the same deploy. SES never returns the key or the selector, so deploy can't see that someone changed them outside Notation.
- If you change the DKIM key, publish the new public key first. SES can't sign your email until it finds the key.
- Write a domain in lowercase. An email address can have uppercase letters only before the `@`.
- Notation can't copy the DKIM keys of an identity in another region.

**Deleting the identity stops all email from it, and you have to verify it again.** Deploy and destroy ask you to approve this loss first.

Deploy refuses an identity that the account already has in the region, such as one that an interrupted deploy made. Delete it in SES and deploy again only if nobody sends with it.

## Email identity policy

A policy lets another AWS account or user send from your identity. This allows one account to use the domain:

```ts [infra/email.ts]
import { SESv2EmailIdentityPolicy } from "@notation/aws/resources/sesv2";

new SESv2EmailIdentityPolicy("email:domain:partner", {
  config: {
    EmailIdentity: domain.outputRef("EmailIdentity"),
    PolicyName: "partner",
    Policy: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::210987654321:root" },
          Action: ["ses:SendEmail", "ses:SendRawEmail"],
          Resource: "arn:aws:ses:eu-west-1:123456789012:identity/example.com",
        },
      ],
    },
  },
});
```

An identity can have up to 20 policies, each with its own name. One resource manages one policy and leaves the others alone. A policy has at most 4,096 characters as JSON.

After a delete, the other account can no longer send from the identity. If you delete the identity, SES deletes its policies too.

## Email template

A template has placeholders in double braces, which your app fills in when it sends an email:

```ts [infra/email.ts]
import { deployment } from "@notation/core";
import { SESv2EmailTemplate } from "@notation/aws/resources/sesv2";

const { app, stage } = deployment();

export const receipt = new SESv2EmailTemplate("email:receipt", {
  config: {
    TemplateName: `${app}--${stage}--receipt`,
    TemplateContent: {
      Subject: "Your order {{orderId}}",
      Text: "Hello {{name}}, thank you for your order.",
      Html: "<p>Hello {{name}}, thank you for your order.</p>",
    },
  },
});
```

A template can have up to 500 KB. Your app can't send email with the template after a delete.

## Custom verification email template

SES sends this email to an address that you want to verify, in place of its own:

```ts [infra/email.ts]
import { SESv2CustomVerificationEmailTemplate } from "@notation/aws/resources/sesv2";

export const verify = new SESv2CustomVerificationEmailTemplate("email:verify", {
  config: {
    TemplateName: `${app}--${stage}--verify`,
    FromEmailAddress: "hello@example.com",
    TemplateSubject: "Confirm your address",
    TemplateContent: "<p>Follow the link to confirm your address.</p>",
    SuccessRedirectionURL: "https://example.com/verified",
    FailureRedirectionURL: "https://example.com/not-verified",
  },
});
```

`FromEmailAddress` must already be verified in SES. An account can have 50 of these templates.

## Contact list

A contact list holds the addresses that you send to, and the topics that each person can subscribe to:

```ts [infra/email.ts]
import { SESv2ContactList } from "@notation/aws/resources/sesv2";

export const customers = new SESv2ContactList("email:customers", {
  config: {
    ContactListName: `${app}--${stage}--customers`,
    Description: "People who have an account",
    Topics: [
      {
        TopicName: "offers",
        DisplayName: "Offers",
        DefaultSubscriptionStatus: "OPT_OUT",
      },
    ],
    AttributesSchema: { country: "STRING" },
  },
});
```

**A delete also removes every contact in the list, with their choices to unsubscribe.** Export the contacts first. Remove the list from each configuration set that uses it before you delete it.

An update sets the whole list of topics and attributes, so deploy removes the ones that aren't in your code. SES refuses to remove a topic that a configuration set uses, or to change `SubscriptionManagement` of an existing topic.

`AttributesSchema` names up to 20 attributes of a contact, with the type `"STRING"`, `"NUMBER"`, `"BOOLEAN"` or `"DATE"`. Deploy doesn't notice if the live attributes differ from your code.

Add contacts from your app. Notation has no resource for a contact, because a deploy could overwrite a person's choice to unsubscribe.

## Configuration set

A configuration set has settings for every email that names it. Your app names the set when it sends, or an [email identity](#email-identity) does with its `ConfigurationSetName`:

```ts [infra/email.ts]
import { SESv2ConfigurationSet } from "@notation/aws/resources/sesv2";

export const receipts = new SESv2ConfigurationSet("email:receipts", {
  config: {
    ConfigurationSetName: `${app}--${stage}--receipts`,
    DeliveryOptions: { TlsPolicy: "REQUIRE" },
    ReputationOptions: { ReputationMetricsEnabled: true },
    SuppressionOptions: { SuppressedReasons: ["BOUNCE", "COMPLAINT"] },
  },
});
```

Only `ConfigurationSetName` is required, and it's fixed. It has up to 64 letters, digits, hyphens and underscores.

| Parameter | Description |
| :--- | :--- |
| `DeliveryOptions` | `TlsPolicy`, where `"REQUIRE"` delivers only over an encrypted connection. Also `SendingPoolName` for a [dedicated IP pool](#dedicated-ip-pool), `MaxDeliverySeconds` and `SharedPoolDeliveryMode` |
| `TrackingOptions` | `CustomRedirectDomain` and `HttpsPolicy` for the links that track opens and clicks, and `MessageThreading` for replies |
| `ReputationOptions` | `ReputationMetricsEnabled`, which sends the bounce and complaint rates to CloudWatch |
| `SendingOptions` | `SendingEnabled`. SES sends nothing with the set if it's `false` |
| `SuppressionOptions` | `SuppressedReasons`, the reasons to put an address on the suppression list, in place of those of the account. Also `SuppressionScope` and `ValidationOptions` |
| `VdmOptions` | The dashboard and the Guardian of the Virtual Deliverability Manager |
| `ArchivingOptions` | `ArchiveArn`, a Mail Manager archive that gets a copy of each email |
| `MessageSecurityOptions` | `SigningScheme`, which signs email with S/MIME |
| `ContactListOptions` | The [contact list](#contact-list) and the topic for the links to unsubscribe |
| `Tags` | All the tags of the set. Deploy removes a tag that someone else added |

- **Deploy leaves a setting alone that your code never had.** AWS doesn't document how to remove most settings, so deploy refuses to remove one from your code. Set the value that you want instead. You can remove `ContactListOptions` and `Tags`.
- **Leave out `SendingOptions` if something else pauses the sending**, such as an alarm on your bounce rate. Otherwise each deploy turns it on again.
- Notation doesn't manage or show `LastFreshStart`, which SES sets when it starts to count the reputation again.

**SES refuses email that names a deleted set.** Before you delete one, remove it from your app and your identities. AWS doesn't document whether a delete also removes its event destinations, so declare them with `receipts.outputRef("ConfigurationSetName")`, as below. Deploy then deletes them first.

## Event destination

SES can report what happens to each email that you send with a configuration set. This sends bounces and complaints to an SNS topic:

```ts [infra/email.ts]
import { SESv2ConfigurationSetEventDestination } from "@notation/aws/resources/sesv2";

export const bounces = new SESv2ConfigurationSetEventDestination(
  "email:bounces",
  {
    config: {
      ConfigurationSetName: receipts.outputRef("ConfigurationSetName"),
      EventDestinationName: "bounces",
      Enabled: true,
      MatchingEventTypes: ["BOUNCE", "COMPLAINT"],
      SnsDestination: {
        TopicArn: "arn:aws:sns:eu-west-1:123456789012:email-bounces",
      },
    },
  },
);
```

The other destinations are `EventBridgeDestination`, `KinesisFirehoseDestination`, `CloudWatchDestination` and `PinpointDestination`. A configuration set can have 10 event destinations.

**Check the destination in AWS after you change it to another kind**, because AWS doesn't document whether an update clears the old one. If each later deploy plans the same change, AWS has kept it.

## Tenant resource association

A tenant separates the email of one of your customers from the rest. An association lets the tenant use an email identity, a configuration set or an email template:

```ts [infra/email.ts]
import { SESv2TenantResourceAssociation } from "@notation/aws/resources/sesv2";

export const acmeDomain = new SESv2TenantResourceAssociation(
  "email:acme:domain",
  {
    config: {
      TenantName: "acme",
      ResourceArn: "arn:aws:ses:eu-west-1:123456789012:identity/acme.example",
    },
  },
);
```

It can't change. For another tenant or ARN, declare a new association with its own resource ID. After a delete, the tenant can no longer send with the resource, which itself stays in SES.

## Dedicated IP pool

A pool groups dedicated IP addresses, so that a configuration set can send from them. **AWS charges for dedicated IP addresses.**

```ts [infra/email.ts]
import { SESv2DedicatedIpPool } from "@notation/aws/resources/sesv2";

export const receiptsPool = new SESv2DedicatedIpPool("email:receipts-pool", {
  config: {
    PoolName: `${app}--${stage}--receipts`,
    ScalingMode: "MANAGED",
  },
});
```

With `"MANAGED"`, SES decides how many addresses you need. With `"STANDARD"`, you request addresses and add them to the pool outside Notation. You can change `"STANDARD"` to `"MANAGED"`, but **SES can't change it back**.

AWS doesn't document what a delete does to the addresses in the pool. Move them to another pool before you delete it.

## Suppressed destination

SES sends nothing to an address on the suppression list. It adds an address by itself after a hard bounce or a complaint. This adds one before the first email:

```ts [infra/email.ts]
import { SESv2SuppressedDestination } from "@notation/aws/resources/sesv2";

export const blocked = new SESv2SuppressedDestination("email:blocked", {
  config: {
    EmailAddress: "old-address@example.com",
    Reason: "COMPLAINT",
  },
});
```

`EmailAddress` is required, in lowercase. `Reason` is required, and is `"BOUNCE"` or `"COMPLAINT"`. Set `TenantName` for the list of a tenant, in place of that of the account.

**The address is personal data, and Notation stores it in the state and shows it in plans.** Use this for the few addresses that belong to your setup. Add the addresses of your customers from your app.

- Your account needs production access to SES before you can add an address.
- Deploy refuses every change. Remove the resource and deploy, then add it again with the new value. SES can send to the address in between.
- Deploy refuses an address that is already on the list. SES sends nothing to it, so you don't need the resource.
- Deploy doesn't notice if the reason differs from your code.

**SES can send to the address again after a delete.** Deploy and destroy refuse to remove an address for which SES has recorded a bounce or a complaint since you added it. If you want to send to it again, remove it in SES first.

## Multi-region endpoint

A multi-region endpoint splits your email between two AWS Regions. SES calls it a global endpoint. The first Region is the one that you deploy to, and `Details` names the second:

```ts [infra/email.ts]
import { SESv2MultiRegionEndpoint } from "@notation/aws/resources/sesv2";

export const global = new SESv2MultiRegionEndpoint("email:global", {
  config: {
    EndpointName: `${app}--${stage}--global`,
    Details: { RoutesDetails: [{ Region: "eu-central-1" }] },
  },
});
```

Your app sends with the output `EndpointId`. Before it does, set up the same email identities, configuration sets and templates in both Regions.

Deploy waits until the endpoint is ready, or until it's gone after a delete. An endpoint can't change. A new endpoint gets another `EndpointId`. Deploy doesn't notice if the live Regions differ from your code.

## Permissions

Deploy needs these permissions of `ses`:

| Resource | Permissions |
| :--- | :--- |
| Email identity | `CreateEmailIdentity`, `GetEmailIdentity`, `DeleteEmailIdentity`, `PutEmailIdentityDkimSigningAttributes`, `PutEmailIdentityDkimAttributes`, `PutEmailIdentityConfigurationSetAttributes`, `PutEmailIdentityFeedbackAttributes`, `PutEmailIdentityMailFromAttributes`, `ListTagsForResource`, `TagResource` and `UntagResource` |
| Email identity policy | `CreateEmailIdentityPolicy`, `GetEmailIdentityPolicies`, `UpdateEmailIdentityPolicy` and `DeleteEmailIdentityPolicy` |
| Email template | `CreateEmailTemplate`, `GetEmailTemplate`, `UpdateEmailTemplate` and `DeleteEmailTemplate` |
| Custom verification email template | `CreateCustomVerificationEmailTemplate`, `GetCustomVerificationEmailTemplate`, `UpdateCustomVerificationEmailTemplate` and `DeleteCustomVerificationEmailTemplate` |
| Contact list | `CreateContactList`, `GetContactList`, `UpdateContactList` and `DeleteContactList` |
| Configuration set | `CreateConfigurationSet`, `GetConfigurationSet`, `UpdateConfigurationSet`, `DeleteConfigurationSet`, `ListTagsForResource`, `TagResource`, `UntagResource`, and `PutConfigurationSetArchivingOptions`, `PutConfigurationSetDeliveryOptions`, `PutConfigurationSetReputationOptions`, `PutConfigurationSetSendingOptions`, `PutConfigurationSetSuppressionOptions`, `PutConfigurationSetTrackingOptions` and `PutConfigurationSetVdmOptions` |
| Event destination | `CreateConfigurationSetEventDestination`, `GetConfigurationSetEventDestinations`, `UpdateConfigurationSetEventDestination` and `DeleteConfigurationSetEventDestination`, with `iam:PassRole` for the role of a Firehose destination |
| Tenant resource association | `CreateTenantResourceAssociation`, `ListTenantResources` and `DeleteTenantResourceAssociation` |
| Dedicated IP pool | `CreateDedicatedIpPool`, `GetDedicatedIpPool`, `PutDedicatedIpPoolScalingAttributes` and `DeleteDedicatedIpPool` |
| Suppressed destination | `PutSuppressedDestination`, `GetSuppressedDestination` and `DeleteSuppressedDestination` |
| Multi-region endpoint | `CreateMultiRegionEndpoint`, `GetMultiRegionEndpoint` and `DeleteMultiRegionEndpoint` |
