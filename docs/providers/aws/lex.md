# Amazon Lex

Amazon Lex runs chat and voice bots. These resources create a bot and its intents, publish versions and aliases of it, copy it to a second region, and decide who can use it.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                           | Manages                                      | Status       |
| :---------------------------------------------- | :------------------------------------------- | :----------- |
| [`AmazonLexV2Bot`](#bot)                        | A bot and its draft version                  | **Untested** |
| [`AmazonLexV2Intent`](#intent)                  | Something that a user wants to do            | **Untested** |
| [`AmazonLexV2BotAlias`](#bot-alias)             | The ID that your app uses to reach a version | **Untested** |
| [`AmazonLexV2BotVersion`](#bot-version)         | A numbered copy of a bot                     | **Untested** |
| [`AmazonLexV2BotReplica`](#bot-replica)         | A copy of a bot in a second region           | **Untested** |
| [`AmazonLexV2ResourcePolicy`](#resource-policy) | Who can use a bot or a bot alias             | **Untested** |

Lex is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-lex-models-v2")
```

Import the classes from `@notation/aws/resources/lex-models-v2`. Notation has no resources for the languages, slots and slot types of a bot. Create them outside Notation.

## Bot

```ts [infra/bookings-bot.ts]
import { deployment } from "@notation/core";
import { AmazonLexV2Bot } from "@notation/aws/resources/lex-models-v2";

const { app, stage } = deployment();

export const bot = new AmazonLexV2Bot("bookings", {
  config: {
    BotName: `${app}-${stage}-bookings`,
    RoleArn: "arn:aws:iam::123456789012:role/bookings-bot",
    DataPrivacy: { childDirected: false },
    IdleSessionTTLInSeconds: 300,
  },
});
```

`DataPrivacy.childDirected` says whether the bot is for children under 13, which the law in the United States (COPPA) asks for. A name must be unique in the account.

`BotType` can't change. A network of bots has the type `BotNetwork`, and lists its bots in `BotMembers`. Deploy refuses to remove `Description`, `BotMembers` and `ErrorLogSettings` once they are set.

**The resource doesn't manage the tags of the bot**, because Lex doesn't return its ARN. `TestBotAliasTags` sets the tags of the test alias once, on create.

**Destroy deletes the bot with all its versions, languages, intents, slots and slot types.** Lex refuses it while the bot has an alias or is in a network of bots.

## Intent

This intent recognises a user who wants to book a table. Add the language `en_GB` to the bot before you deploy it:

```ts [infra/bookings-bot.ts]
import { AmazonLexV2Intent } from "@notation/aws/resources/lex-models-v2";

export const bookTable = new AmazonLexV2Intent("bookings:book-table", {
  config: {
    BotId: bot.outputRef("BotId"),
    BotVersion: "DRAFT",
    LocaleId: "en_GB",
    IntentName: "BookTable",
    SampleUtterances: [
      { utterance: "Book a table" },
      { utterance: "I want to eat at your place" },
    ],
    FulfillmentCodeHook: { enabled: true },
  },
});
```

`BotId`, `BotVersion` and `LocaleId` can't change, and only `DRAFT` can be edited. Deploy refuses to remove another setting once it is set. Build the language after you change an intent.

**The resource doesn't manage `slotPriorities`**, the order in which Lex asks for the slots. AWS doesn't say whether an update keeps it, so check the order after a deploy that changes the intent.

**Destroy deletes the intent and its slots.**

## Bot alias

An app reaches a bot through an alias. Point the alias to another version to release it:

```ts [infra/bookings-bot.ts]
import { AmazonLexV2BotAlias } from "@notation/aws/resources/lex-models-v2";

export const live = new AmazonLexV2BotAlias("bookings:live", {
  config: {
    BotId: bot.outputRef("BotId"),
    BotAliasName: "live",
    BotVersion: "1",
    BotAliasLocaleSettings: { en_GB: { enabled: true } },
  },
});
```

Everything but `BotId` can change, and the ID of the alias stays the same. A session that is open keeps its version. Deploy refuses to remove a setting once it is set. The name must be unique in the bot. **The resource doesn't manage tags.**

`ConversationLogSettings` can store what users say in CloudWatch Logs and S3, which can be personal data.

**Destroy deletes the ID of the alias**, and apps that use it stop working. Lex refuses it while a network of bots uses the alias.

## Bot version

You edit the `DRAFT` version of a bot. This publishes a copy of its English language that can't change:

```ts [infra/bookings-bot.ts]
import { AmazonLexV2BotVersion } from "@notation/aws/resources/lex-models-v2";

export const v1 = new AmazonLexV2BotVersion("bookings:1", {
  config: {
    BotId: "ABCDE12345",
    Description: "First release",
    BotVersionLocaleSpecification: {
      en_GB: { sourceBotVersion: "DRAFT" },
    },
  },
});
```

Build the languages in Lex before you deploy. The output `BotVersion` is the number that Lex assigns.

**Deploy doesn't publish another version when the draft changes.** Declare a second version with a new resource ID. If you remove a version from your code, deploy deletes its copy of the bot. Lex refuses to delete a version that an alias or a network of bots uses.

## Bot replica

Lex can keep a copy of a bot in a second region. The copy gets the aliases of the bot and the versions that they use:

```ts [infra/bookings-bot.ts]
import { AmazonLexV2BotReplica } from "@notation/aws/resources/lex-models-v2";

export const replica = new AmazonLexV2BotReplica("bookings:replica", {
  config: { BotId: "ABCDE12345", ReplicaRegion: "eu-central-1" },
});
```

Lex only pairs N. Virginia with Oregon, and London with Frankfurt. Deploy to the region of the original bot. You can't edit the replica, and clients in the second region can't use it after a delete. Lex doesn't replicate networks of bots.

## Resource policy

A resource policy lets other accounts or services use a bot or a bot alias:

```ts [infra/bookings-bot.ts]
import { AmazonLexV2ResourcePolicy } from "@notation/aws/resources/lex-models-v2";

const alias =
  "arn:aws:lex:eu-west-2:123456789012:bot-alias/ABCDE12345/FGHIJ67890";

export const policy = new AmazonLexV2ResourcePolicy("bookings:policy", {
  config: {
    ResourceArn: alias,
    Policy: JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "partner",
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::210987654321:root" },
          Action: "lex:RecognizeText",
          Resource: alias,
        },
      ],
    }),
  },
});
```

**Deploy manages the whole policy.** It fails if the bot or alias already has one. Later, an update or a delete also removes statements that someone else added, such as with `CreateResourcePolicyStatement`. Deploy compares the policy as text, so if Lex returns it in another format, each deploy plans the same change.

## Permissions

| Resource        | Permissions                                                                                                                                                                                                                                                                                                                                                                          |
| :-------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bot             | `CreateBot`, `DescribeBot`, `UpdateBot` and `DeleteBot` of `lex`, and `iam:PassRole` for the role. A delete also needs the `Delete` permissions of what is in the bot, such as `DeleteBotVersion`, `DeleteBotLocale`, `DeleteIntent`, `DeleteSlot` and `DeleteSlotType`. A network of bots needs `DescribeBotAlias` and `DescribeBotVersion`. `TestBotAliasTags` needs `TagResource` |
| Intent          | `CreateIntent`, `DescribeIntent`, `UpdateIntent` and `DeleteIntent` of `lex`                                                                                                                                                                                                                                                                                                         |
| Bot alias       | `CreateBotAlias`, `DescribeBotAlias`, `UpdateBotAlias` and `DeleteBotAlias` of `lex`, and `DeleteResourcePolicy` if the alias has a policy                                                                                                                                                                                                                                           |
| Bot version     | `CreateBotVersion`, `DescribeBotVersion`, `DeleteBotVersion` and `DescribeBotAlias` of `lex`                                                                                                                                                                                                                                                                                         |
| Bot replica     | `CreateBotReplica`, `DescribeBotReplica`, `DeleteBotReplica`, `DescribeBotAlias` and `DescribeBotVersion` of `lex`. The first replica can also need permission to create the service-linked role of Lex                                                                                                                                                                              |
| Resource policy | `CreateResourcePolicy`, `DescribeResourcePolicy`, `UpdateResourcePolicy` and `DeleteResourcePolicy` of `lex`                                                                                                                                                                                                                                                                         |
