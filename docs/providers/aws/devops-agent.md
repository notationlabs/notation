# AWS DevOps Agent

AWS DevOps Agent investigates incidents and runs agents that you define. Everything belongs to an agent space. Notation manages the triggers that start a custom agent. Create the agent space and the custom agent outside Notation first.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`DevOpsAgentTrigger`](#trigger) | A schedule that starts a custom agent | **Untested** |

DevOps Agent is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-devops-agent")
```

Import the class from the path of the service, `@notation/aws/resources/devops-agent`.

## Trigger

This trigger starts a custom agent every morning:

```ts [infra/agents.ts]
import { DevOpsAgentTrigger } from "@notation/aws/resources/devops-agent";

export const morningCheck = new DevOpsAgentTrigger("agents:morning", {
  config: {
    AgentSpaceId: "a1b2c3d4-5678-90ab-cdef-example11111",
    Type: "schedule",
    Condition: { schedule: { expression: "cron(0 7 * * ? *)" } },
    Action: { task: { agent: "custom:example-asset-id" } },
    Status: "Active",
  },
});
```

`Action` names the agent as `custom:` and its asset ID. AWS's API accepts any JSON in `Action`, so the types can't find a mistake in it. AWS's documentation doesn't list the values of `Type` either. Copy `Type` and the shape of `Action` from a trigger that works in your account.

Set `Status` to `"Inactive"` to pause the trigger. It is the only parameter that can change. Deploy can't see whether the other parameters differ from your code.

**Don't put a secret in `Action`, because the state of your app stores it as plain text.**

## Permissions

Deploy needs the permissions `CreateTrigger`, `GetTrigger`, `UpdateTrigger` and `DeleteTrigger` of `aidevops`.
