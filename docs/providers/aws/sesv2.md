# Amazon SES

Amazon Simple Email Service (SES) sends email for your app. These resources manage the templates of the email, the lists of people who get it, and how SES sends it and reports on it. They use version 2 of the SES API.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage that doesn't send production email first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`SESv2EmailTemplate`](#email-template) | The subject and body of an email | **Untested** |
| [`SESv2CustomVerificationEmailTemplate`](#custom-verification-email-template) | The email that asks someone to verify their address | **Untested** |
| [`SESv2ContactList`](#contact-list) | A list of recipients and the topics they can choose | **Untested** |
| [`SESv2ConfigurationSetEventDestination`](#event-destination) | Where SES reports deliveries, bounces and complaints | **Untested** |
| [`SESv2TenantResourceAssociation`](#tenant-resource-association) | What a tenant can use to send email | **Untested** |
| [`SESv2DedicatedIpPool`](#dedicated-ip-pool) | A group of IP addresses that only you send from | **Untested** |
| [`SESv2MultiRegionEndpoint`](#multi-region-endpoint) | An endpoint that sends from two AWS Regions | **Untested** |

SES is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-sesv2")
```

Notation doesn't manage email identities, configuration sets, tenants or the contacts in a list. Create them outside Notation and use their names in your code.

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/sesv2`.

- **Names are fixed.** Deploy refuses a change of a name, and fails if the name already exists in the account and region.
- **Notation doesn't manage their tags.** Tags that you add in AWS stay as they are.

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

## Event destination

SES can report what happens to each email that you send with a configuration set. This sends bounces and complaints to an SNS topic:

```ts [infra/email.ts]
import { SESv2ConfigurationSetEventDestination } from "@notation/aws/resources/sesv2";

export const bounces = new SESv2ConfigurationSetEventDestination(
  "email:bounces",
  {
    config: {
      ConfigurationSetName: "shop",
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

export const receipts = new SESv2DedicatedIpPool("email:receipts-pool", {
  config: {
    PoolName: `${app}--${stage}--receipts`,
    ScalingMode: "MANAGED",
  },
});
```

With `"MANAGED"`, SES decides how many addresses you need. With `"STANDARD"`, you request addresses and add them to the pool outside Notation. You can change `"STANDARD"` to `"MANAGED"`, but **SES can't change it back**.

AWS doesn't document what a delete does to the addresses in the pool. Move them to another pool before you delete it.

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
| Email template | `CreateEmailTemplate`, `GetEmailTemplate`, `UpdateEmailTemplate` and `DeleteEmailTemplate` |
| Custom verification email template | `CreateCustomVerificationEmailTemplate`, `GetCustomVerificationEmailTemplate`, `UpdateCustomVerificationEmailTemplate` and `DeleteCustomVerificationEmailTemplate` |
| Contact list | `CreateContactList`, `GetContactList`, `UpdateContactList` and `DeleteContactList` |
| Event destination | `CreateConfigurationSetEventDestination`, `GetConfigurationSetEventDestinations`, `UpdateConfigurationSetEventDestination` and `DeleteConfigurationSetEventDestination`, with `iam:PassRole` for the role of a Firehose destination |
| Tenant resource association | `CreateTenantResourceAssociation`, `ListTenantResources` and `DeleteTenantResourceAssociation` |
| Dedicated IP pool | `CreateDedicatedIpPool`, `GetDedicatedIpPool`, `PutDedicatedIpPoolScalingAttributes` and `DeleteDedicatedIpPool` |
| Multi-region endpoint | `CreateMultiRegionEndpoint`, `GetMultiRegionEndpoint` and `DeleteMultiRegionEndpoint` |
