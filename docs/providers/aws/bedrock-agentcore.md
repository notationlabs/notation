# Amazon Bedrock AgentCore

AgentCore hosts AI agents on AWS. An agent runs in a runtime or a harness, and reaches its tools and models through a gateway. These resources manage the addresses, routes and limits around agents that already exist.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                             | Manages                                             | Status       |
| :-------------------------------------------------------------------------------- | :-------------------------------------------------- | :----------- |
| [`BedrockAgentCoreControlAgentRuntimeEndpoint`](#endpoints)                       | An address for one version of an agent runtime      | **Untested** |
| [`BedrockAgentCoreControlHarnessEndpoint`](#endpoints)                            | An address for one version of a harness             | **Untested** |
| [`BedrockAgentCoreControlGatewayRule`](#gateway-rule)                             | Where a gateway sends a request                     | **Untested** |
| [`BedrockAgentCoreControlGatewayRateLimit`](#gateway-rate-limit)                  | How much traffic a gateway accepts                  | **Untested** |
| [`BedrockAgentCoreControlWorkloadIdentity`](#workload-identity)                   | An identity that an agent uses to get access tokens | **Untested** |
| [`BedrockAgentCoreControlApiKeyCredentialProvider`](#api-key-credential-provider) | An API key that agents use for another service      | **Untested** |

AgentCore is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-bedrock-agentcore-control")
```

Import the classes from `@notation/aws/resources/bedrock-agentcore-control`. Notation doesn't manage runtimes, harnesses, gateways or gateway targets. Create them outside Notation, and use their IDs in your code.

**Deploy never takes over an existing resource.** It fails if the name already exists. Descriptions and some other settings are required, because AWS doesn't document whether an update that leaves one out also clears it.

## Endpoints

AWS makes a new version of a runtime each time that you update it. An endpoint is a fixed name that points to one of the versions, so you can release a version when you choose:

```ts [infra/support-agent.ts]
import { BedrockAgentCoreControlAgentRuntimeEndpoint } from "@notation/aws/resources/bedrock-agentcore-control";

export const live = new BedrockAgentCoreControlAgentRuntimeEndpoint(
  "agent:live",
  {
    config: {
      AgentRuntimeId: "support-a1b2c3d4e5",
      EndpointName: "live",
      TargetVersion: "3",
      Description: "Customer traffic",
    },
  },
);
```

To release another version, change `TargetVersion`. Deploy waits until the endpoint is ready. `EndpointName` has 1 to 48 letters, digits and underscores, and can't change. Callers that use the endpoint fail after you delete it.

`BedrockAgentCoreControlHarnessEndpoint` does the same for a harness, with `HarnessId` in place of `AgentRuntimeId`.

## Gateway rule

A gateway checks its rules for each request. This rule sends the requests for one model to the target `eu-models`:

```ts [infra/support-agent.ts]
import { BedrockAgentCoreControlGatewayRule } from "@notation/aws/resources/bedrock-agentcore-control";

export const euModels = new BedrockAgentCoreControlGatewayRule(
  "gateway:eu-models",
  {
    config: {
      GatewayIdentifier: "support-a1b2c3d4e5",
      Priority: 100,
      Description: "Keep these requests in the EU",
      Conditions: [
        {
          matchModels: {
            anyOf: [
              { value: "amazon.nova-lite-v1:0", operator: "StringEquals" },
            ],
          },
        },
      ],
      Actions: [
        { routeToTarget: { staticRoute: { targetName: "eu-models" } } },
      ],
    },
  },
);
```

- `Conditions` has up to 3 entries, each with `matchPrincipals`, `matchPaths` or `matchModels`. Use `[]` for a rule without conditions.
- Each of the `Actions` has `routeToTarget` or `configurationBundle`. Both can also split the traffic by weight.

Everything except `GatewayIdentifier` can change. Set `operator` yourself. If AWS fills in a value that your code leaves out, each deploy plans the same change.

## Gateway rate limit

A rate limit counts the traffic for each combination of its dimensions, such as the target and the tool:

```ts [infra/support-agent.ts]
import { BedrockAgentCoreControlGatewayRateLimit } from "@notation/aws/resources/bedrock-agentcore-control";

export const searchLimit = new BedrockAgentCoreControlGatewayRateLimit(
  "gateway:search",
  {
    config: {
      GatewayIdentifier: "support-a1b2c3d4e5",
      RateLimitId: "search",
      Description: "Protect the search service",
      DimensionKeys: ["targetName"],
      Entries: [
        {
          dimensions: { targetName: "search" },
          requests: [{ rate: 50, period: "second" }],
        },
      ],
    },
  },
);
```

Each entry needs a value for every key in `DimensionKeys`. It limits `requests`, `tokens` or `connections`, per `"second"` or `"minute"`. **A rate of 0 blocks the traffic.**

`RateLimitId` and `DimensionKeys` can't change. After you remove a rate limit from your code, the gateway no longer applies it. A change can take 30 seconds to reach the gateway.

## Workload identity

An agent uses a workload identity to ask AgentCore for access tokens of other services:

```ts [infra/support-agent.ts]
import { BedrockAgentCoreControlWorkloadIdentity } from "@notation/aws/resources/bedrock-agentcore-control";

export const identity = new BedrockAgentCoreControlWorkloadIdentity(
  "agent:identity",
  {
    config: {
      WorkloadIdentityName: "support-agent",
      AllowedResourceOauth2ReturnUrls: [
        "https://support.example.com/oauth/done",
      ],
    },
  },
);
```

After a user signs in, AgentCore only returns them to a URL in `AllowedResourceOauth2ReturnUrls`. Use `[]` if the agent has no such sign-in. After a delete, the agent can't get tokens with this identity.

## API key credential provider

This gives agents an API key that stays in AWS Secrets Manager. `secretId` and `jsonKey` point to a value in a secret that you manage:

```ts [infra/support-agent.ts]
import { BedrockAgentCoreControlApiKeyCredentialProvider } from "@notation/aws/resources/bedrock-agentcore-control";

export const weather = new BedrockAgentCoreControlApiKeyCredentialProvider(
  "agent:weather",
  {
    config: {
      ApiKeyCredentialProviderName: "weather",
      ApiKeySecretSource: "EXTERNAL",
      ApiKeySecretConfig: { secretId: "weather-api", jsonKey: "apiKey" },
    },
  },
);
```

With `ApiKeySecretSource: "MANAGED"`, AWS creates the secret from `ApiKey` instead. Read the key from an environment variable, and never write it in your code. Notation marks it as sensitive.

Deploy can't see whether the live key or the live secret differs from your code.

## Permissions

Deploy needs these permissions of `bedrock-agentcore`. Resources with `Tags` also need `ListTagsForResource`, `TagResource` and `UntagResource`. Rules and rate limits have no tags.

| Resource                    | Permissions                                                                                                                            |
| :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------------- |
| Endpoint of a runtime       | `CreateAgentRuntimeEndpoint`, `GetAgentRuntimeEndpoint`, `UpdateAgentRuntimeEndpoint` and `DeleteAgentRuntimeEndpoint`                 |
| Endpoint of a harness       | `CreateHarnessEndpoint`, `GetHarnessEndpoint`, `UpdateHarnessEndpoint` and `DeleteHarnessEndpoint`                                     |
| Gateway rule                | `CreateGatewayRule`, `GetGatewayRule`, `UpdateGatewayRule` and `DeleteGatewayRule`                                                     |
| Gateway rate limit          | `CreateGatewayRateLimit`, `GetGatewayRateLimit`, `UpdateGatewayRateLimit` and `DeleteGatewayRateLimit`                                 |
| Workload identity           | `CreateWorkloadIdentity`, `GetWorkloadIdentity`, `UpdateWorkloadIdentity` and `DeleteWorkloadIdentity`                                 |
| API key credential provider | `CreateApiKeyCredentialProvider`, `GetApiKeyCredentialProvider`, `UpdateApiKeyCredentialProvider` and `DeleteApiKeyCredentialProvider` |
