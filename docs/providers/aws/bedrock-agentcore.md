# Amazon Bedrock AgentCore

AgentCore hosts AI agents on AWS. An agent runs in a runtime or a harness, and reaches its tools and models through a gateway. These resources manage what surrounds the agents, such as addresses, routes, tools, policies, tests and payments.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                             | Manages                                              | Status       |
| :-------------------------------------------------------------------------------- | :--------------------------------------------------- | :----------- |
| [`BedrockAgentCoreControlAgentRuntimeEndpoint`](#endpoints)                       | An address for one version of an agent runtime       | **Untested** |
| [`BedrockAgentCoreControlHarnessEndpoint`](#endpoints)                            | An address for one version of a harness              | **Untested** |
| [`BedrockAgentCoreControlGatewayRule`](#gateway-rule)                             | Where a gateway sends a request                      | **Untested** |
| [`BedrockAgentCoreControlGatewayRateLimit`](#gateway-rate-limit)                  | How much traffic a gateway accepts                   | **Untested** |
| [`BedrockAgentCoreControlWorkloadIdentity`](#workload-identity)                   | An identity that an agent uses to get access tokens  | **Untested** |
| [`BedrockAgentCoreControlApiKeyCredentialProvider`](#api-key-credential-provider) | An API key that agents use for another service       | **Untested** |
| [`BedrockAgentCoreControlGatewayTarget`](#gateway-target)                         | A tool, agent or model behind a gateway              | **Untested** |
| [`BedrockAgentCoreControlPolicyEngine`](#policies)                                | A set of policies                                    | **Untested** |
| [`BedrockAgentCoreControlPolicy`](#policies)                                      | A rule that allows or forbids a tool call            | **Untested** |
| [`BedrockAgentCoreControlBrowser`](#browser-and-code-interpreter)                 | A browser that agents control                        | **Untested** |
| [`BedrockAgentCoreControlBrowserProfile`](#browser-and-code-interpreter)          | Saved cookies and logins for browser sessions        | **Untested** |
| [`BedrockAgentCoreControlCodeInterpreter`](#browser-and-code-interpreter)         | A sandbox where agents run code                      | **Untested** |
| [`BedrockAgentCoreControlCapacityProvider`](#capacity-provider)                   | EC2 instances in your account that run agents        | **Untested** |
| [`BedrockAgentCoreControlDataset`](#datasets-and-evaluators)                      | Test cases for an agent                              | **Untested** |
| [`BedrockAgentCoreControlEvaluator`](#datasets-and-evaluators)                    | A judge that scores an agent                         | **Untested** |
| [`BedrockAgentCoreControlConsentPortal`](#consent-portal)                         | A website where users allow access to their accounts | **Untested** |
| [`BedrockAgentCoreControlPaymentManager`](#payments)                              | Payments that agents make                            | **Untested** |
| [`BedrockAgentCoreControlPaymentConnector`](#payments)                            | A payment provider, such as Stripe                   | **Untested** |

AgentCore is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-bedrock-agentcore-control")
```

Import the classes from `@notation/aws/resources/bedrock-agentcore-control`. Notation doesn't manage gateways, runtimes or harnesses. Create them outside Notation, and use their IDs in your code. Runtimes and harnesses can have environment variables, which often contain secrets, and Notation can't keep those out of its state yet.

**Deploy never takes over an existing resource.** It fails if the name already exists. Descriptions and some other settings are required, because AWS doesn't document whether an update that leaves one out also clears it. Others are optional, but deploy refuses to remove them once they are set.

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

## Gateway target

A target is something that a gateway can reach, such as an MCP server:

```ts [infra/support-agent.ts]
import { BedrockAgentCoreControlGatewayTarget } from "@notation/aws/resources/bedrock-agentcore-control";

export const search = new BedrockAgentCoreControlGatewayTarget(
  "gateway:search",
  {
    config: {
      GatewayIdentifier: "support-a1b2c3d4e5",
      GatewayTargetName: "search",
      TargetConfiguration: {
        mcp: { mcpServer: { endpoint: "https://search.example.com/mcp" } },
      },
    },
  },
);
```

`TargetConfiguration` has one of `mcp`, `http` or `inference`. To sign in to the target, set `CredentialProviderConfigurations` to the ARN of a credential provider.

If a user has to authorize the target, deploy finishes before that. Open the target in AWS to get the link.

The resource refuses these settings. The first two can contain a secret, which state would keep as plain text, and the last has no documented shape:

- `staticQueryParameters` of an HTTP target
- `customParameters` of an OAuth credential provider
- `parameterValues` of a connector

If you set one of them outside Notation, the next update of the target might remove it. Don't put a secret in an endpoint URL either. Once set, the other optional parameters can't be removed, except for `CertificateConfigurations`.

## Policies

A policy engine holds policies, which decide which tool calls a gateway lets through:

```ts [infra/support-agent.ts]
import {
  BedrockAgentCoreControlPolicy,
  BedrockAgentCoreControlPolicyEngine,
} from "@notation/aws/resources/bedrock-agentcore-control";

export const engine = new BedrockAgentCoreControlPolicyEngine("tools", {
  config: { PolicyEngineName: "shop_tools", Description: "Tools of the shop" },
});

export const refunds = new BedrockAgentCoreControlPolicy("tools:refunds", {
  config: {
    PolicyEngineId: engine.outputRef("PolicyEngineId"),
    PolicyName: "refunds",
    Description: "Refunds below 100",
    Definition: {
      cedar: {
        statement: `permit(
  principal,
  action == AgentCore::Action::"refunds___refund",
  resource == AgentCore::Gateway::"arn:aws:bedrock-agentcore:eu-west-1:123456789012:gateway/support-a1b2c3d4e5"
) when { context.input.amount < 100 };`,
      },
    },
    EnforcementMode: "LOG_ONLY",
  },
});
```

With `EnforcementMode: "LOG_ONLY"`, AWS records the decision but doesn't block the call. Change it to `"ACTIVE"` when the log looks right. Names can't change.

**When you remove a policy, its rule stops at once**, also if it forbids something. Remove all policies of an engine before the engine.

Deploy can't see whether `ValidationMode` differs from your code. It doesn't manage the guardrail providers of an engine, in `policyInformationProviderConfiguration`, and an update might remove those that you add outside Notation.

## Browser and code interpreter

Agents can use a browser, and a sandbox that runs code:

```ts [infra/support-agent.ts]
import {
  BedrockAgentCoreControlBrowser,
  BedrockAgentCoreControlBrowserProfile,
  BedrockAgentCoreControlCodeInterpreter,
} from "@notation/aws/resources/bedrock-agentcore-control";

export const browser = new BedrockAgentCoreControlBrowser("browser", {
  config: {
    BrowserName: "research",
    NetworkConfiguration: { networkMode: "PUBLIC" },
  },
});

export const python = new BedrockAgentCoreControlCodeInterpreter("python", {
  config: {
    CodeInterpreterName: "reports",
    NetworkConfiguration: { networkMode: "PUBLIC" },
  },
});

export const profile = new BedrockAgentCoreControlBrowserProfile("profile", {
  config: { BrowserProfileName: "supplier_portal" },
});
```

With `networkMode: "VPC"`, also set `vpcConfig`. Names have letters, digits and underscores. **Only `Tags` can change.** For other settings, declare a resource with a new ID and name, then remove the old one. Deploy doesn't notice if the live settings differ from your code.

A browser profile keeps cookies and other data of browser sessions. **Destroying the profile deletes them.** Recordings in S3 stay when you destroy a browser.

## Capacity provider

A capacity provider runs agents on EC2 instances in your account:

```ts [infra/support-agent.ts]
import { BedrockAgentCoreControlCapacityProvider } from "@notation/aws/resources/bedrock-agentcore-control";

export const instances = new BedrockAgentCoreControlCapacityProvider(
  "instances",
  {
    config: {
      CapacityProviderName: "agents",
      Description: "Instances for agents",
      PermissionsConfiguration: {
        capacityProviderOperatorRoleArn:
          "arn:aws:iam::123456789012:role/agent-instances",
      },
      ComputeConfiguration: {
        ec2Configuration: {
          launchTemplateSource: {
            launchParameters: {
              operatingSystem: "LINUX_ARM64",
              instanceRequirements: { allowedInstanceTypes: ["m7g.large"] },
            },
          },
          vpcConfiguration: {
            subnets: ["subnet-0123456789abcdef0"],
            securityGroups: ["sg-0123456789abcdef0"],
          },
        },
      },
    },
  },
);
```

**You pay for the instances and volumes that it starts.** Only `Description` and `Tags` can change. Destroying the provider can also delete its volumes.

## Datasets and evaluators

A dataset has test cases for an agent, and an evaluator scores the answers:

```ts [infra/support-agent.ts]
import {
  BedrockAgentCoreControlDataset,
  BedrockAgentCoreControlEvaluator,
} from "@notation/aws/resources/bedrock-agentcore-control";

export const questions = new BedrockAgentCoreControlDataset("questions", {
  config: {
    DatasetName: "support_questions",
    SchemaType: "AGENTCORE_EVALUATION_PREDEFINED_V1",
    Source: { s3Source: { s3Uri: "s3://shop-evaluation/questions.jsonl" } },
  },
});

export const polite = new BedrockAgentCoreControlEvaluator("polite", {
  config: {
    EvaluatorName: "polite",
    Level: "TRACE",
    EvaluatorConfig: {
      llmAsAJudge: {
        instructions:
          "Judge whether the answer is polite. Context: {context}. Answer: {assistant_turn}",
        ratingScale: {
          categorical: [
            { label: "polite", definition: "Friendly and respectful" },
            { label: "rude", definition: "Dismissive or offensive" },
          ],
        },
        modelConfig: {
          bedrockEvaluatorModelConfig: { modelId: "amazon.nova-lite-v1:0" },
        },
      },
    },
  },
});
```

AWS reads the file in `Source` only when it creates the dataset. Deploy can't add, change or see the examples after that, and it doesn't support examples in your code. Only `Description` and `Tags` can change. **Destroying a dataset deletes every version of it.**

An evaluator can also call a Lambda function, in `codeBased`. AWS refuses to change or delete an evaluator that an active online evaluation uses. The resource refuses `additionalModelRequestFields`.

## Consent portal

On a consent portal, users sign in and allow agents to use their accounts:

```ts [infra/support-agent.ts]
import { BedrockAgentCoreControlConsentPortal } from "@notation/aws/resources/bedrock-agentcore-control";

export const portal = new BedrockAgentCoreControlConsentPortal("portal", {
  config: {
    ConsentPortalName: "support",
    ExecutionRoleArn: "arn:aws:iam::123456789012:role/consent-portal",
    IdpConfig: {
      credentialProviderArn:
        "arn:aws:bedrock-agentcore:eu-west-1:123456789012:token-vault/default/oauth2credentialprovider/staff",
      scopes: ["openid"],
    },
    Sources: [{ type: "agentcore-gateway", identifier: "support-a1b2c3d4e5" }],
  },
});
```

`Sources` lists the gateways of the portal. The name and the sources can't change.

## Payments

A payment manager lets agents pay, and a connector links it to a payment provider:

```ts [infra/support-agent.ts]
import {
  BedrockAgentCoreControlPaymentConnector,
  BedrockAgentCoreControlPaymentManager,
} from "@notation/aws/resources/bedrock-agentcore-control";

export const payments = new BedrockAgentCoreControlPaymentManager("payments", {
  config: {
    PaymentManagerName: "purchases",
    AuthorizerType: "AWS_IAM",
    RoleArn: "arn:aws:iam::123456789012:role/agent-payments",
  },
});

export const stripe = new BedrockAgentCoreControlPaymentConnector(
  "payments:stripe",
  {
    config: {
      PaymentManagerId: payments.outputRef("PaymentManagerId"),
      PaymentConnectorName: "stripe",
      Type: "Stripe",
      CredentialProviderConfigurations: [
        {
          stripe: {
            credentialProviderArn:
              "arn:aws:bedrock-agentcore:eu-west-1:123456789012:token-vault/default/paymentcredentialprovider/stripe",
          },
        },
      ],
    },
  },
);
```

The credentials of the provider stay in a payment credential provider, which you create outside Notation. `AuthorizerType` can also be `"CUSTOM_JWT"`, which needs an `AuthorizerConfiguration`.

If a connector needs a user to sign in, deploy finishes before that. Open the connector in AWS to get the link. Remove the connectors before their manager. Names and `ProvisionMode` can't change.

## Permissions

Deploy needs these permissions of `bedrock-agentcore`. Resources with `Tags` also need `ListTagsForResource`, `TagResource` and `UntagResource`. Rules, rate limits, gateway targets, policies and payment connectors have no tags. A resource with a role also needs `iam:PassRole` for it.

| Resource                    | Permissions                                                                                                                                                    |
| :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Endpoint of a runtime       | `CreateAgentRuntimeEndpoint`, `GetAgentRuntimeEndpoint`, `UpdateAgentRuntimeEndpoint` and `DeleteAgentRuntimeEndpoint`                                         |
| Endpoint of a harness       | `CreateHarnessEndpoint`, `GetHarnessEndpoint`, `UpdateHarnessEndpoint` and `DeleteHarnessEndpoint`                                                             |
| Gateway rule                | `CreateGatewayRule`, `GetGatewayRule`, `UpdateGatewayRule` and `DeleteGatewayRule`                                                                             |
| Gateway rate limit          | `CreateGatewayRateLimit`, `GetGatewayRateLimit`, `UpdateGatewayRateLimit` and `DeleteGatewayRateLimit`                                                         |
| Workload identity           | `CreateWorkloadIdentity`, `GetWorkloadIdentity`, `UpdateWorkloadIdentity` and `DeleteWorkloadIdentity`                                                         |
| API key credential provider | `CreateApiKeyCredentialProvider`, `GetApiKeyCredentialProvider`, `UpdateApiKeyCredentialProvider` and `DeleteApiKeyCredentialProvider`                         |
| Gateway target              | `CreateGatewayTarget`, `GetGatewayTarget`, `UpdateGatewayTarget` and `DeleteGatewayTarget`, and `SynchronizeGatewayTargets` for some targets                   |
| Policy engine               | `CreatePolicyEngine`, `GetPolicyEngine`, `UpdatePolicyEngine` and `DeletePolicyEngine`                                                                         |
| Policy                      | `CreatePolicy`, `GetPolicy`, `UpdatePolicy` and `DeletePolicy`                                                                                                 |
| Browser                     | `CreateBrowser`, `GetBrowser` and `DeleteBrowser`                                                                                                              |
| Browser profile             | `CreateBrowserProfile`, `GetBrowserProfile` and `DeleteBrowserProfile`                                                                                         |
| Code interpreter            | `CreateCodeInterpreter`, `GetCodeInterpreter` and `DeleteCodeInterpreter`                                                                                      |
| Capacity provider           | `CreateCapacityProvider`, `GetCapacityProvider`, `UpdateCapacityProvider` and `DeleteCapacityProvider`                                                         |
| Dataset                     | `CreateDataset`, `GetDataset`, `UpdateDataset` and `DeleteDataset`                                                                                             |
| Evaluator                   | `CreateEvaluator`, `GetEvaluator`, `UpdateEvaluator` and `DeleteEvaluator`                                                                                     |
| Consent portal              | `CreateConsentPortal`, `GetConsentPortal`, `UpdateConsentPortal` and `DeleteConsentPortal`                                                                     |
| Payment manager             | `CreatePaymentManager`, `GetPaymentManager`, `UpdatePaymentManager` and `DeletePaymentManager`                                                                 |
| Payment connector           | `CreatePaymentConnector`, `GetPaymentConnector`, `UpdatePaymentConnector` and `DeletePaymentConnector`, and `GetPaymentCredentialProvider` for some connectors |
