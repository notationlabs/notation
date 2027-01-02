# AWS End User Messaging SMS

AWS End User Messaging sends text messages, voice messages and RCS messages. These resources manage phone numbers, keywords, opt-outs, pools of phone numbers, limits by country, and the agents and registrations that carriers ask for. AWS's API calls the service Pinpoint SMS and Voice v2.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                    | Manages                                           | Status       |
| :----------------------------------------------------------------------- | :------------------------------------------------ | :----------- |
| [`EndUserMessagingOptOutList`](#opt-out-list)                            | The people who don't want your messages           | **Untested** |
| [`EndUserMessagingPool`](#pool)                                          | Phone numbers and sender IDs that send as a group | **Untested** |
| [`EndUserMessagingProtectConfiguration`](#protect-configuration)         | Which countries you can send to                   | **Untested** |
| [`EndUserMessagingRcsAgent`](#rcs-agent)                                 | The identity that sends your RCS messages         | **Untested** |
| [`EndUserMessagingRegistration`](#registration)                          | A form that carriers or regulators must approve   | **Untested** |
| [`EndUserMessagingPhoneNumber`](#phone-number)                           | A phone number that you lease                     | **Untested** |
| [`EndUserMessagingKeyword`](#keyword)                                    | The answer to a word that someone texts you       | **Untested** |
| [`EndUserMessagingOptedOutNumber`](#opted-out-number)                    | One person who doesn't want your messages         | **Untested** |
| [`EndUserMessagingProtectConfigurationNumberOverride`](#number-override) | A rule for one phone number                       | **Untested** |
| [`EndUserMessagingNotifyConfiguration`](#notify-configuration)           | Sending codes without your own phone number       | **Untested** |

There's no resource for registration attachments. Upload the documents with another tool. There's also none that adds a phone number to an existing pool.

End User Messaging SMS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-pinpoint-sms-voice-v2")
```

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/pinpoint-sms-voice-v2`.

- **Names and IDs are fixed.** Deploy refuses a change of the name of an opt-out list, and fails if the name already exists. AWS assigns the IDs of the other resources.
- **`DeletionProtectionEnabled` is required** where AWS has it. While it is `true`, AWS refuses a destroy, so deploy `false` first.
- **`Tags` is an object**, such as `{ team: "growth" }`. Deploy removes a tag that isn't in your code. Keywords, opted-out numbers and number overrides have no tags.

## Opt-out list

AWS adds a phone number to the opt-out list when its owner replies `STOP`, and then sends it no more messages:

```ts [infra/messaging.ts]
import { deployment } from "@notation/core";
import { EndUserMessagingOptOutList } from "@notation/aws/resources/pinpoint-sms-voice-v2";

const { app, stage } = deployment();

export const optOuts = new EndUserMessagingOptOutList("sms:opt-outs", {
  config: { OptOutListName: `${app}-${stage}-marketing` },
});
```

Only `Tags` can change. The phone numbers in the list aren't part of the resource.

**A destroy deletes the record of who opted out.** You could then send messages to people who refused them, so export the list first. AWS refuses to delete a list that a phone number or pool uses.

## Pool

A pool sends from any of its phone numbers and sender IDs. AWS creates it with the first of them:

```ts [infra/messaging.ts]
import { EndUserMessagingPool } from "@notation/aws/resources/pinpoint-sms-voice-v2";

export const marketing = new EndUserMessagingPool("sms:marketing", {
  config: {
    OriginationIdentity: "phone-0123456789abcdef0123456789abcdef",
    IsoCountryCode: "US",
    MessageType: "PROMOTIONAL",
    DeletionProtectionEnabled: true,
  },
});
```

Only `DeletionProtectionEnabled` and `Tags` can change. Add and remove the other phone numbers outside Notation.

**The resource doesn't manage the opt-out list, two-way messages, self-managed opt-outs or shared routes of a pool.** AWS copies most of these settings from the first phone number. It doesn't document whether an update keeps the settings that it doesn't mention. If you changed them outside Notation, check them after a deploy that changes `DeletionProtectionEnabled`.

A destroy deletes the pool and its keywords, and releases the links to its phone numbers. Code that sends with the pool's ID stops working.

## Protect configuration

A protect configuration allows or blocks messages by country. It starts with every country allowed:

```ts [infra/messaging.ts]
import { EndUserMessagingProtectConfiguration } from "@notation/aws/resources/pinpoint-sms-voice-v2";

export const countries = new EndUserMessagingProtectConfiguration(
  "sms:countries",
  {
    config: {
      DeletionProtectionEnabled: true,
      Tags: { Name: "Marketing countries" },
    },
  },
);
```

AWS shows the tag `Name` as the name of the configuration. Set the rules for each country, and attach the configuration, outside Notation.

**A destroy deletes the country rules.** AWS refuses it while the configuration is the account's default or is attached to a configuration set.

## RCS agent

An RCS agent is the sender that people see in their messaging app:

```ts [infra/messaging.ts]
import { EndUserMessagingRcsAgent } from "@notation/aws/resources/pinpoint-sms-voice-v2";

export const shop = new EndUserMessagingRcsAgent("sms:shop", {
  config: {
    DeletionProtectionEnabled: true,
    OptOutListName: optOuts.outputRef("OptOutListName"),
  },
});
```

`OptOutListName`, `DeletionProtectionEnabled` and `Tags` can change. An agent needs registrations for tests and for each country before it can send. Deploy doesn't wait for them.

**The resource doesn't manage two-way messages, inbound media, events or self-managed opt-outs.** AWS doesn't document whether an update keeps these settings. If you set them outside Notation, check them after a deploy that changes the agent.

Delete the registrations of an agent before you destroy it. A new agent needs new registrations.

## Registration

Some countries require a registration before you can send messages. This one is for a company that sends to phones in the United States:

```ts [infra/messaging.ts]
import { EndUserMessagingRegistration } from "@notation/aws/resources/pinpoint-sms-voice-v2";

export const brand = new EndUserMessagingRegistration("sms:brand", {
  config: { RegistrationType: "US_TEN_DLC_BRAND_REGISTRATION" },
});
```

Only `Tags` can change. Deploy creates an empty form. Fill it in and submit it in the AWS console, and follow its review there.

**A destroy deletes the form, its versions and its review.** AWS refuses to delete a 10DLC brand that has campaigns, or a campaign that has phone numbers.

## Phone number

**AWS charges for a phone number from the day you request it until you release it.** This requests a number that can only send test messages:

```ts [infra/messaging.ts]
import { EndUserMessagingPhoneNumber } from "@notation/aws/resources/pinpoint-sms-voice-v2";

export const simulator = new EndUserMessagingPhoneNumber("sms:simulator", {
  config: {
    IsoCountryCode: "US",
    MessageType: "TRANSACTIONAL",
    NumberCapabilities: ["SMS"],
    NumberType: "SIMULATOR",
    DeletionProtectionEnabled: true,
  },
});
```

Only `OptOutListName`, `InternationalSendingEnabled`, `DeletionProtectionEnabled` and `Tags` can change. AWS refuses to change a number that is in a pool.

Many numbers need an approved registration before they can send. Deploy doesn't wait for that, so check that the number is `ACTIVE` in the AWS console.

**The resource doesn't manage two-way messages or self-managed opt-outs.** AWS doesn't document whether an update keeps these settings. If you set them outside Notation, check them after a deploy that changes the number.

**A destroy releases the number, and you can't get it back.** Set `DeletionProtectionEnabled` to `true` for a number that people know. AWS refuses to release a number that is in a pool.

## Keyword

AWS sends this answer when someone texts `HOURS` to your number:

```ts [infra/messaging.ts]
import { EndUserMessagingKeyword } from "@notation/aws/resources/pinpoint-sms-voice-v2";

export const hours = new EndUserMessagingKeyword("sms:hours", {
  config: {
    OriginationIdentity: "phone-0123456789abcdef0123456789abcdef",
    Keyword: "HOURS",
    KeywordMessage: "We're open from 9:00 to 17:00.",
    KeywordAction: "AUTOMATIC_RESPONSE",
  },
});
```

`OriginationIdentity` is the ID or ARN of a phone number, a pool or an RCS agent. Only the message and the action can change. Write the keyword in capitals, because deploy fails if AWS returns it in another case.

Deploy refuses a keyword that already exists. Every number has `HELP` and `STOP`, so you can't manage those two here. If someone else creates the same keyword while deploy runs, deploy can overwrite it.

## Opted-out number

This adds one person to an opt-out list, such as someone who called you:

```ts [infra/messaging.ts]
import { EndUserMessagingOptedOutNumber } from "@notation/aws/resources/pinpoint-sms-voice-v2";

export const caller = new EndUserMessagingOptedOutNumber("sms:caller", {
  config: {
    OptOutListName: optOuts.outputRef("OptOutListName"),
    OptedOutNumber: "+12065550100",
  },
});
```

Use the name of the list, not its ARN, and the number with its country code. Nothing can change. The phone number is personal data, and it will be in your code and in the state.

Deploy refuses a number that is already in the list. If the person opts out while deploy runs, deploy can take over their entry.

**A destroy lets you send messages to the person again**, even if they have also replied `STOP` since. AWS lets you remove a number only once in 30 days.

## Number override

An override allows or blocks one phone number, whatever the protect configuration says about its country:

```ts [infra/messaging.ts]
import { EndUserMessagingProtectConfigurationNumberOverride } from "@notation/aws/resources/pinpoint-sms-voice-v2";

export const blocked = new EndUserMessagingProtectConfigurationNumberOverride(
  "sms:blocked",
  {
    config: {
      ProtectConfigurationId: countries.outputRef("ProtectConfigurationId"),
      DestinationPhoneNumber: "+12065550101",
      Action: "BLOCK",
    },
  },
);
```

`Action` and `ExpirationTimestamp`, a `Date`, can change. Without `ExpirationTimestamp`, the rule has no end. Remove an expired rule from your code, because deploy might try to create it again. The phone number will be in your code and in the state.

Deploy refuses a number that already has a rule. If someone else creates one while deploy runs, deploy can overwrite it. After a destroy, the rule of the country applies again.

## Notify configuration

Notify sends codes to confirm a sign-in from numbers that AWS owns:

```ts [infra/messaging.ts]
import { EndUserMessagingNotifyConfiguration } from "@notation/aws/resources/pinpoint-sms-voice-v2";

export const codes = new EndUserMessagingNotifyConfiguration("sms:codes", {
  config: {
    DisplayName: "Example Shop",
    UseCase: "CODE_VERIFICATION",
    EnabledChannels: ["SMS"],
    EnabledCountries: ["US", "GB"],
    DeletionProtectionEnabled: true,
  },
});
```

`DisplayName` and `UseCase` can't change. Deploy refuses to remove `EnabledCountries` once it is set.

AWS reviews the display name. Deploy waits while the review is pending, and fails if AWS rejects the name. If AWS asks for more verification, deploy finishes, but the configuration can't send yet.

**A destroy deletes the ID and the approval of the name.** Code that sends with the ID stops working.

## Permissions

Deploy needs these permissions:

| Resource              | Permissions of `sms-voice`                                                                                                                          |
| :-------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------- |
| Opt-out list          | `CreateOptOutList`, `DescribeOptOutLists`, `DeleteOptOutList`                                                                                       |
| Pool                  | `CreatePool`, `DescribePools`, `UpdatePool`, `DeletePool`                                                                                           |
| Protect configuration | `CreateProtectConfiguration`, `DescribeProtectConfigurations`, `UpdateProtectConfiguration`, `DeleteProtectConfiguration`                           |
| RCS agent             | `CreateRcsAgent`, `DescribeRcsAgents`, `UpdateRcsAgent`, `DeleteRcsAgent`                                                                           |
| Registration          | `CreateRegistration`, `DescribeRegistrations`, `DeleteRegistration`                                                                                 |
| Phone number          | `RequestPhoneNumber`, `DescribePhoneNumbers`, `UpdatePhoneNumber`, `ReleasePhoneNumber`                                                             |
| Keyword               | `PutKeyword`, `DescribeKeywords`, `DeleteKeyword`                                                                                                   |
| Opted-out number      | `PutOptedOutNumber`, `DescribeOptedOutNumbers`, `DeleteOptedOutNumber`                                                                              |
| Number override       | `PutProtectConfigurationRuleSetNumberOverride`, `ListProtectConfigurationRuleSetNumberOverrides`, `DeleteProtectConfigurationRuleSetNumberOverride` |
| Notify configuration  | `CreateNotifyConfiguration`, `DescribeNotifyConfigurations`, `UpdateNotifyConfiguration`, `DeleteNotifyConfiguration`                               |
| Resources with tags   | `ListTagsForResource`, `TagResource`, `UntagResource`                                                                                               |

Deploy finds a resource in the list of all of its kind, so allow the `Describe` permissions on `*`.
