# Amazon OpenSearch memory

Amazon OpenSearch memory keeps what an AI agent should remember. An agent writes events, such as the messages of a chat, into a space.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                   | Manages                        | Status       |
| :-------------------------------------- | :----------------------------- | :----------- |
| [`AmazonOpenSearchMemorySpace`](#space) | A store of events and memories | **Untested** |

OpenSearch memory is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-opensearchmemory")
```

Import the class from the path of the service, `@notation/aws/resources/opensearchmemory`.

## Space

This creates a space that keeps events for 30 days:

```ts [infra/agent.ts]
import { AmazonOpenSearchMemorySpace } from "@notation/aws/resources/opensearchmemory";

export const memory = new AmazonOpenSearchMemorySpace("agent-memory", {
  config: {
    SpaceName: "support-agent",
    EventExpiryDays: 30,
    MemoryExpiryDays: 0, // ← 0 keeps memories without a limit
  },
});
```

**The space only stores events until you add a memory strategy.** A strategy turns events into memories, such as facts about a user. Its prompt can hold sensitive text, so Notation leaves strategies out. Add them in AWS. Deploy keeps them, and neither shows nor changes them.

- `SpaceName` and `EncryptionConfiguration` can't change.
- You can change `EventExpiryDays`, `MemoryExpiryDays` and `ExtractionModelId`, but not remove them. New periods apply only to events and memories that are written later.
- `Tags` is an object. Deploy removes a tag that isn't in your code.

**Destroying the space permanently deletes its events and memories.** Deploy doesn't check whether the space is empty.

## Permissions

Deploy needs `CreateSpace`, `GetSpace`, `UpdateSpace`, `DeleteSpace`, `ListTagsForResource`, `TagResource` and `UntagResource` of `osm`. With your own KMS key, it also needs `kms:CreateGrant` for the key.
