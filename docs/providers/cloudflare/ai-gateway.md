# AI Gateway

Cloudflare AI Gateway sits between your application and AI providers such as OpenAI. Your application sends its requests to a gateway, and the gateway passes them on. On the way, the gateway can cache answers, limit requests, cap spending and keep logs.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **AI Gateway Write** permission on the account (see [Cloudflare Overview](./overview.md)).

| Resource | Manages |
| :--- | :--- |
| [`AiGateway`](#gateway) | The gateway and its settings |
| [`AiGatewayPolicy`](#policies) | Which requests the gateway accepts, and how much callers can spend |
| [`AiGatewayModelAlias`](#model-aliases) | A name that stands for a list of models |
| [`AiGatewayDynamicRoute`](#dynamic-routes) | A flow that chooses a model for each request |
| [`AiGatewayProviderKey`](#provider-keys) | The key that the gateway uses for an AI provider. **Untested** |
| [`AiGatewayCustomDomain`](#custom-domains) | Your own hostname for the gateway |
| [`AiGatewayDataset`](#datasets) | A saved selection of the gateway's logs |
| [`AiGatewayCustomProvider`](#custom-providers) | An AI provider that Cloudflare doesn't know, for the whole account |
| [`AiGatewayCustomProviderCost`](#prices) | The prices of a custom provider's models |

## Gateway

Declare a gateway with `aiGateway.AiGateway` from `@notation/cloudflare/resources`. This gateway serves the support chat of a shop:

```ts [infra/ai.ts]
import { deployment } from "@notation/core";
import { aiGateway } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const gateway = new aiGateway.AiGateway("gateway:chat", {
  config: {
    GatewayId: `${app}-${stage}-chat`,
    CacheTtl: 300, // seconds
    CacheInvalidateOnUpdate: true,
    CollectLogs: true,
    RateLimitingInterval: 60, // seconds
    RateLimitingLimit: 100, // requests in each interval
  },
});
```

`GatewayId` is part of the URL that your application calls. It has 1 to 64 lowercase letters, digits, underscores and single hyphens. Set `CacheTtl` to `0` for no cache, and `RateLimitingLimit` and `RateLimitingInterval` to `0` for no limit.

The other parameters are optional. If you leave one out, a new gateway gets Cloudflare's default.

### Change a gateway

Deploy changes a gateway in place, except for its `GatewayId` and its account. Deploy refuses those changes, because they need a new gateway and would delete the logs of the old one.

**Removing an optional parameter from your code doesn't reset it.** The gateway keeps its current value, because Cloudflare doesn't say how to clear most settings. Set the value that you want instead. `Authentication` and `WorkersAiBillingMode` are different. Without them in your code, deploy sets them to `true` and `"postpaid"`.

Deploy refuses some updates:

- **A lower `LogManagement`, or a change of `LogManagementStrategy` from `"STOP_INSERTING"` to `"DELETE_OLDEST"`.** Either could delete logs. Export the logs that you need, make the change in the Cloudflare dashboard, then deploy. Deploy also stops here when someone raised `LogManagement` outside Notation. Update your code to match, or lower it in the dashboard.
- **A `LogManagement`, or a `LogManagementStrategy` of `"DELETE_OLDEST"`, when Cloudflare doesn't return the gateway's current value.** Deploy can't tell whether the change would delete logs. Set both parameters when you create the gateway, or make the change in the dashboard first.
- **Any update of a gateway that reports usage to Stripe.** Notation doesn't manage that setting, and an update could remove it.

`notation plan` doesn't show these refusals, because deploy finds them when it reads the gateway before the update.

A gateway with authentication on can't turn it off.

### Delete a gateway

Deploy deletes a gateway that you remove from your code, and [`notation destroy`](../../cli/destroy.md) deletes all of them. Both ask you to approve the loss of the logs first. Requests to the gateway then fail.

The gateway `default` is an exception. Cloudflare creates it again when an authenticated request asks for it.

### Gateways that already exist

Deploy fails if the account already has a gateway with the `GatewayId`, so it never takes over a gateway that something else made. Choose another `GatewayId`.

### Keep secrets out of Otel

`Otel` sends traces to your collectors. **Notation saves its `headers` in state**, so don't put a token there. Store the collector's token in the Secrets Store of `StoreId`, and name it in `authorization`.

## Policies

A policy decides what a gateway does with the requests that match it. This policy lets each user spend 5 US dollars a day:

```ts [infra/ai.ts]
export const dailyCap = new aiGateway.AiGatewayPolicy("policy:daily-cap", {
  config: {
    GatewayId: gateway.outputRef("GatewayId"),
    PolicyName: "daily-cap",
    Actor: "{cf.user.email}", // ← counts the spending of each email
    Condition: "true",
    Resource: {}, // ← all models and providers
    Action: {
      type: "limit",
      amount: 5,
      technique: "named-interval",
      period: "daily",
      alerts: [{ percentage: 80 }],
    },
  },
});
```

- `Action.type` is `"limit"`, `"block"` or `"no-limit"`. A `"block"` with `except: true` blocks the requests that don't match `Resource`.
- A limit with the technique `"named-interval"` takes a `period`. The techniques `"fixed"` and `"sliding"` take a `window` in seconds. Only `"named-interval"` accepts `alerts`.
- `Resource` can list `models` and `providers`. When it has both, `providers` must have exactly one entry.

A new or changed policy can take up to 15 minutes to apply everywhere. Set `Enabled` to `false` to keep a policy without applying it.

Deploy changes a policy in place, except for its `GatewayId`. Deploy treats the count of what callers have spent as lost when it deletes a policy, so it refuses to replace one, and asks you before it deletes one.

Notation has no resource for policy drafts, which the dashboard uses to propose changes. When someone commits a draft, the live policy keeps the draft's ID, so Notation could later overwrite or discard a new draft that someone else saved for that policy.

## Model aliases

A model alias gives a name to a list of models. Your application asks for the alias, so you can change the models without changing the application:

```ts [infra/ai.ts]
export const chatModel = new aiGateway.AiGatewayModelAlias("alias:chat", {
  config: {
    GatewayId: gateway.outputRef("GatewayId"),
    AliasName: "chat", // ← applications ask for custom/chat
    Models: [
      { model: "openai/gpt-4o-mini" },
      { model: "openai/gpt-4o", providers: ["openai"] },
    ],
  },
});
```

All of the models must support the same request protocol, and an alias can't contain another alias. `Routing` chooses between the models. Remove it from your code to clear it.

`AliasName` is unique in the gateway, and deploy fails if the gateway already has the name. Deploy changes everything except `GatewayId` in place. Changing `AliasName` breaks the applications that still ask for the old name.

## Dynamic routes

A dynamic route is a flow that chooses a model for each request. Your application asks for the route by its name, such as `dynamic/support`. This route falls back to a second model when the first one fails:

```ts [infra/ai.ts]
export const supportRoute = new aiGateway.AiGatewayDynamicRoute(
  "route:support",
  {
    config: {
      GatewayId: gateway.outputRef("GatewayId"),
      RouteName: "support",
      Elements: [
        {
          id: "start",
          type: "start",
          outputs: { next: { elementId: "small" } },
        },
        {
          id: "small",
          type: "model",
          properties: {
            provider: "openai",
            model: "gpt-4o-mini",
            timeout: 60000, // milliseconds
            retries: 1,
          },
          outputs: {
            success: { elementId: "end" },
            fallback: { elementId: "large" },
          },
        },
        {
          id: "large",
          type: "model",
          properties: {
            provider: "openai",
            model: "gpt-4o",
            timeout: 60000,
            retries: 1,
          },
          outputs: {
            success: { elementId: "end" },
            fallback: { elementId: "end" }, // ← required, also for the last model
          },
        },
        { id: "end", type: "end", outputs: {} },
      ],
    },
  },
);
```

The first element has the type `"start"`. Each output names the ID of the next element. [Cloudflare's guide](https://developers.cloudflare.com/ai-gateway/features/routing/dynamic-routing/json-configuration/) describes the other types, such as conditions and limits. Don't put a secret in `Elements`, because deploy saves them in state.

**Deploy can only change `RouteName`.** Applications that still ask for the old name then fail. Cloudflare keeps each change of the elements as a new version, which this resource doesn't manage:

- Deploy refuses a change of `Elements` in your code, because it would delete the route and its saved versions. Declare a second route with the new elements, move your application to it, then remove the first one.
- Deploy doesn't notice if someone activates another version in the Cloudflare dashboard.

Deleting a route deletes its saved versions, so deploy asks you first. Requests to the route then fail.

## Provider keys

> **`AiGatewayProviderKey` is Untested.** It only follows Cloudflare's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`.

With a provider key, your application doesn't have to send the key of the AI provider. The gateway reads it from the Secrets Store and adds it to each request:

```ts [infra/ai.ts]
import { sources } from "@notation/std/resources";

const openaiKey = new sources.Env("openai-key", {
  config: { key: "OPENAI_API_KEY" },
});

export const openai = new aiGateway.AiGatewayProviderKey("key:openai", {
  config: {
    GatewayId: gateway.outputRef("GatewayId"),
    ProviderSlug: "openai",
    Alias: "default",
    DefaultConfig: true,
    Secret: openaiKey.credentials.value,
    SecretId: "<secret ID>",
  },
});
```

**Create the secret in the Secrets Store first, with the same key.** Cloudflare compares `Secret` with it. The gateway finds the secret by its name, which is `<gateway ID>_<provider slug>_<alias>` by default, such as `shop-dev-chat_openai_default`. [`SecretsStoreSecret`](./secrets.md) can't make it, because it only gives a secret to Workers. Turn on `Authentication` for the gateway too.

To rotate the key, change it in the Secrets Store, then deploy with the new value. Cloudflare doesn't return the key, so deploy doesn't notice a change outside Notation. It also doesn't compare the other parameters, which can't change.

> **Deleting a provider key also deletes the secret from the Secrets Store**, even though you created the secret yourself. Requests that need the key then fail. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete.

Notation doesn't manage the `aws_role` setting, with which Amazon Bedrock uses an IAM role in place of a key.

## Custom domains

A custom domain serves the gateway at a hostname in one of your Cloudflare zones. Traffic needs a proxied `CNAME` record that points at Cloudflare, so declare the record with [`DNSRecord`](./dns.md):

```ts [infra/ai.ts]
import { aiGateway, dns } from "@notation/cloudflare/resources";

const ZoneId = "023e105f4ecef8ad9ca31a8372d0c353";

export const aiDomain = new aiGateway.AiGatewayCustomDomain("domain:ai", {
  config: {
    GatewayId: gateway.outputRef("GatewayId"),
    Hostname: "ai.example.com",
    ZoneId,
    MinTLS: "1.2",
  },
});

export const aiRecord = new dns.DNSRecord("record:ai", {
  config: {
    ZoneId,
    Type: "CNAME",
    RecordName: "ai.example.com",
    Content: aiDomain.outputRef("CnameTarget"),
    Proxied: true,
  },
});
```

The record needs the **DNS: Edit** permission on the zone.

**Deploy doesn't wait until the domain works.** Cloudflare checks the domain after the record exists. The dashboard shows when it is active.

A domain can't change. If you change `Hostname`, `ZoneId`, `MinTLS` or `GatewayId`, deploy deletes the domain and creates it again, and the hostname doesn't work in between. Cloudflare doesn't return `ZoneId` or `MinTLS`, so deploy doesn't notice when they differ from your code.

Deploy fails if a gateway already uses the hostname. Cloudflare returns `CnameTarget` only when it creates the domain. If deploy stops at that moment, remove the domain in the dashboard and deploy again.

## Datasets

A dataset saves a selection of the gateway's logs for evaluations. Cloudflare has deprecated datasets, and they aren't available to new accounts. This dataset selects slow requests:

```ts [infra/ai.ts]
export const slowRequests = new aiGateway.AiGatewayDataset("dataset:slow", {
  config: {
    GatewayId: gateway.outputRef("GatewayId"),
    DatasetName: "slow-requests",
    Enable: true,
    Filters: [{ key: "duration", operator: "gt", value: [5000] }],
  },
});
```

Deploy changes everything except `GatewayId` in place.

## Custom providers

A custom provider connects your gateways to an AI provider that Cloudflare doesn't know, such as models that you host. It belongs to the account, so all gateways can use it:

```ts [infra/ai.ts]
export const ownModels = new aiGateway.AiGatewayCustomProvider("provider:own", {
  config: {
    ProviderName: "Shop models",
    Slug: `${app}-${stage}-models`, // ← requests use custom-<Slug>
    BaseUrl: "https://models.example.com",
    Enable: true,
    Headers: "{}",
  },
});
```

`Headers` is a JSON object of extra headers, written as a string. It is required, so that you clear the headers with `"{}"`. It can take a credential, such as the value of a [source](./secrets.md). Cloudflare's answer isn't compared with it, so deploy doesn't notice a change to the headers outside Notation.

Deploy changes a provider in place, and clears an optional parameter that you remove. It refuses to replace a provider, because a new provider has another ID, which its stored keys and prices use. Deleting a provider stops the requests that go through it at once.

`Slug` is unique in the account, and deploy fails if another provider has it.

### Prices

AI Gateway doesn't know what a custom provider's models cost. Declare a price for them:

```ts [infra/ai.ts]
export const smallModelPrice = new aiGateway.AiGatewayCustomProviderCost(
  "price:small",
  {
    config: {
      CustomProviderId: ownModels.outputRef("CustomProviderId"),
      Model: "small-",
      ModelRule: "starts-with", // ← small-1, small-2, ...
      TokenPricing: { input_tokens: 0.000001, output_tokens: 0.000002 },
      Enable: true,
    },
  },
);
```

`TokenPricing` holds prices for each token. Cloudflare returns them in another form, so deploy doesn't notice a change to the prices outside Notation. Cloudflare also doesn't say what happens to a price that you remove from `TokenPricing`. Check the prices in Cloudflare after you remove one.

Changing `CustomProviderId` replaces the price. Deploy changes everything else in place.

## Interrupted deploys

When a deploy stops while it creates one of these resources, the next deploy can't look up what was made:

| Resource | The next deploy |
| :--- | :--- |
| `AiGatewayPolicy`, `AiGatewayDataset`, `AiGatewayCustomProviderCost`, `AiGatewayDynamicRoute` | Creates it again and prints a warning. Delete the extra one, whose ID isn't in your deployment |
| `AiGatewayProviderKey` | Tries to create it again and prints a warning. Cloudflare might refuse the second one. Read [the steps below](#interrupted-provider-key) before you delete either of them |
| `AiGateway`, `AiGatewayModelAlias`, `AiGatewayCustomDomain`, `AiGatewayCustomProvider` | Fails, because the name is taken. If the stopped deploy made it, delete it in Cloudflare and deploy again |

### Interrupted provider key

> **Don't delete an extra provider key before you have the key of the AI provider at hand.** Both provider keys use the same secret in the Secrets Store, because its name comes from the gateway, the provider and the alias. Deleting either provider key also deletes that secret, and requests that need it then fail.

The warning from deploy says to delete an extra resource by hand. If Cloudflare has two provider keys for the same gateway, provider and alias, do this instead:

1. Get the key from the AI provider, or from where you keep it. Cloudflare doesn't show it again.
2. In Cloudflare, delete the provider key whose ID isn't in your deployment.
3. Create the secret in the Secrets Store again, with the same name and key.
4. Send a request through the gateway, and check that the remaining provider key works.

If Cloudflare refuses the second one because the first one exists, check that the stopped deploy made the first one and that no other deployment uses it. Then get the key, delete that provider key in Cloudflare, create the secret again, and deploy.

## Reference

Every class derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. If you change that variable, deploy refuses to move the resources. Set it back, or deploy to another stage.

`aiGateway.AiGateway` (`cloudflare/ai-gateway/AiGateway`):

| Parameter | Description |
| :--- | :--- |
| `GatewayId` | Required, immutable |
| `CacheTtl` | Required. Seconds to cache an answer, at most one month |
| `CacheInvalidateOnUpdate` | Required. Whether an update of the gateway clears its cache |
| `CollectLogs` | Required. Whether the gateway logs requests. A request can override it with a header |
| `RateLimitingInterval`, `RateLimitingLimit` | Required. The interval in seconds, and the requests that it allows |
| `RateLimitingTechnique` | `"fixed"` or `"sliding"` |
| `Authentication` | Whether requests need a token. Defaults to `true` |
| `ByokOnly` | Whether requests must use your own provider keys, and never Unified Billing |
| `RetryMaxAttempts`, `RetryDelay`, `RetryBackoff` | 1 to 5 attempts, 0 to 60000 milliseconds, and `"constant"`, `"linear"` or `"exponential"` |
| `LogManagement`, `LogManagementStrategy` | 10000 to 10000000 logs, and `"STOP_INSERTING"` or `"DELETE_OLDEST"` when the gateway has that many |
| `LogClassification`, `Logpush`, `LogpushPublicKey` | Other settings of the logs |
| `Dlp`, `Guardrails` | Checks of the content of requests and answers |
| `SpendLimits` | Older spending rules. Use a [policy](#policies) for a new gateway |
| `Otel` | Up to 5 collectors for traces |
| `StoreId` | The Secrets Store that has the gateway's keys |
| `MultiproviderEnabled` | Whether a request can use every provider that serves its model |
| `WorkersAiBillingMode` | `"postpaid"` or `"unified"`. Defaults to `"postpaid"` |
| `Zdr` | Sends Cloudflare's `zdr` setting |

`aiGateway.AiGatewayDynamicRoute` (`cloudflare/ai-gateway/AiGatewayDynamicRoute`) outputs `DynamicRouteId`:

| Parameter | Description |
| :--- | :--- |
| `GatewayId` | Required, immutable |
| `RouteName` | Required name |
| `Elements` | Required, immutable list of `{ id, type, outputs, properties? }`. The type is `"start"`, `"conditional"`, `"percentage"`, `"rate"`, `"model"` or `"end"` |

`aiGateway.AiGatewayProviderKey` (`cloudflare/ai-gateway/AiGatewayProviderKey`) outputs `ProviderKeyId`. Everything except `Secret` is immutable:

| Parameter | Description |
| :--- | :--- |
| `GatewayId` | Required |
| `ProviderSlug` | Required. The AI provider, such as `"openai"` |
| `Alias` | Required. The gateway uses the alias `"default"` unless a request names another one |
| `DefaultConfig` | Required. Sends Cloudflare's `default_config` setting |
| `Secret` | Required credential with the provider's key |
| `SecretId` | ID of the secret in the Secrets Store |
| `RateLimit`, `RateLimitPeriod` | Send Cloudflare's `rate_limit` and `rate_limit_period` settings. The period defaults to `60` |

The other classes output the ID that Cloudflare gives them: `PolicyId`, `ModelAliasId`, `DatasetId`, `CustomProviderId` and `CustomProviderCostId`. `AiGatewayCustomDomain` outputs `CnameTarget`.

An account on the Free plan can have 10 gateways, and a paid account 20. A gateway can have 100 policies and 100 model aliases.
