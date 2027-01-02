# AWS Agent Registry

AWS Agent Registry lists agents and tools that others can find. A publisher proves that you own the domain under which your records appear.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                         | Manages               | Status       |
| :-------------------------------------------- | :-------------------- | :----------- |
| [`AgentRegistryControlPublisher`](#publisher) | A domain that you own | **Untested** |

Agent Registry is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-agent-registry-control")
```

Import the class from the path of the service, `@notation/aws/resources/agent-registry-control`.

## Publisher

```ts [infra/agents.ts]
import { AgentRegistryControlPublisher } from "@notation/aws/resources/agent-registry-control";

export const publisher = new AgentRegistryControlPublisher("agents:publisher", {
  config: { Value: { domain: "example.com" } },
});
```

**Add a DNS record after the first deploy.** The output `DomainChallenge` has the `recordName` and the `recordValue` of a TXT record. AWS verifies the domain once it finds the record. Keep the record, because AWS suspends the publisher if it goes missing.

Deploy doesn't wait for the verification, and doesn't report when it fails. Check the status of the publisher in AWS. After a failure, ask AWS to validate the publisher again. AWS then expects a new value in the record.

Only `Tags` can change. Deploy fails if the domain already has a publisher, also one in another account.

Remove the publisher from every record before you destroy it. Deploy waits until the publisher is gone. If a deploy stops during the create, look for the publisher in AWS before you deploy again, and delete it if it is yours.

## Permissions

Deploy needs `CreatePublisher`, `GetPublisher`, `DeletePublisher`, `TagResource` and `UntagResource` of `agent-registry`.
