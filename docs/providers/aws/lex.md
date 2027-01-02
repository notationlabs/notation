# Amazon Lex

Amazon Lex runs chat and voice bots. These resources publish versions of a bot, copy it to a second region, and decide who can use it.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                           | Manages                            | Status       |
| :---------------------------------------------- | :--------------------------------- | :----------- |
| [`AmazonLexV2BotVersion`](#bot-version)         | A numbered copy of a bot           | **Untested** |
| [`AmazonLexV2BotReplica`](#bot-replica)         | A copy of a bot in a second region | **Untested** |
| [`AmazonLexV2ResourcePolicy`](#resource-policy) | Who can use a bot or a bot alias   | **Untested** |

Lex is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-lex-models-v2")
```

Import the classes from `@notation/aws/resources/lex-models-v2`. Notation doesn't manage bots, their languages or their aliases. Create them outside Notation, and use the ID of the bot in your code.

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

| Resource        | Permissions                                                                                                                                                                                             |
| :-------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Bot version     | `CreateBotVersion`, `DescribeBotVersion`, `DeleteBotVersion` and `DescribeBotAlias` of `lex`                                                                                                            |
| Bot replica     | `CreateBotReplica`, `DescribeBotReplica`, `DeleteBotReplica`, `DescribeBotAlias` and `DescribeBotVersion` of `lex`. The first replica can also need permission to create the service-linked role of Lex |
| Resource policy | `CreateResourcePolicy`, `DescribeResourcePolicy`, `UpdateResourcePolicy` and `DeleteResourcePolicy` of `lex`                                                                                            |
