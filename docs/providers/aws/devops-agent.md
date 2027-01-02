# AWS DevOps Agent

AWS DevOps Agent investigates incidents and runs agents that you define. Everything belongs to an agent space. Notation manages agent spaces, the services that they can use, and the triggers that start a custom agent. Create the custom agents outside Notation.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                 | Manages                                              | Status       |
| :---------------------------------------------------- | :--------------------------------------------------- | :----------- |
| [`DevOpsAgentTrigger`](#trigger)                      | A schedule that starts a custom agent                | **Untested** |
| [`DevOpsAgentAgentSpace`](#agent-space)               | A place for agents, their settings and their results | **Untested** |
| [`DevOpsAgentRegisteredService`](#registered-service) | Another service that agents can use                  | **Untested** |

DevOps Agent is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-devops-agent")
```

Import the classes from the path of the service, `@notation/aws/resources/devops-agent`.

## Agent space

```ts [infra/agents.ts]
import { DevOpsAgentAgentSpace } from "@notation/aws/resources/devops-agent";

export const space = new DevOpsAgentAgentSpace("agents:space", {
  config: {
    AgentSpaceName: "shop",
    Description: "Incidents of the shop",
  },
});
```

`KmsKeyArn` can't change. Deploy refuses to remove `Description`, `Locale`, `Preferences` or `AwsSourceMode` once it is set, because AWS doesn't document how. Set another value instead. If you set `Preferences`, AWS resets each preference that it leaves out.

Notation doesn't manage the tags of an agent space, or what you connect to it.

**Destroying an agent space deletes its settings, its connections and the results of its investigations.** For an organization, AWS also removes the stacks and roles that DevOps Agent deployed.

## Registered service

This registers an MCP server that accepts requests signed by an IAM role:

```ts [infra/agents.ts]
import { DevOpsAgentRegisteredService } from "@notation/aws/resources/devops-agent";

export const runbooks = new DevOpsAgentRegisteredService("agents:runbooks", {
  config: {
    ServiceType: "mcpserversigv4",
    ServiceDetails: {
      mcpserversigv4: {
        name: "runbooks",
        endpoint: "https://runbooks.example.com/mcp",
        authorizationConfig: {
          region: "eu-west-1",
          service: "execute-api",
          roleArn: "arn:aws:iam::123456789012:role/runbooks-agent",
        },
      },
    },
  },
});
```

**Notation refuses every setting that holds a secret**, such as `clientSecret`, `apiKey`, `bearerToken` and custom headers, because state would store it as plain text. So these services can't be registered with Notation: GitLab, New Relic, PagerDuty, and other agents that need a key or a token. Dynatrace and ServiceNow only work without a login. Register the others outside Notation.

If a service needs a sign-in in the browser, as Datadog does, deploy only starts the registration and doesn't show the link. Register it in the console instead.

Nothing can change after the create, and deploy can't see whether the settings in AWS differ from your code. To change a service, declare another one with another ID, move your agents to it, then remove the old one. Notation doesn't manage its tags.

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

| Resource           | Permissions of `aidevops`                                                             |
| :----------------- | :------------------------------------------------------------------------------------ |
| Trigger            | `CreateTrigger`, `GetTrigger`, `UpdateTrigger`, `DeleteTrigger`                       |
| Agent space        | `CreateAgentSpace`, `GetAgentSpace`, `UpdateAgentSpace`, `DeleteAgentSpace`           |
| Registered service | `RegisterService`, `GetService`, `DeregisterService`, and `iam:PassRole` for its role |
