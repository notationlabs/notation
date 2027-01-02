# Amazon EventBridge

Route application and AWS service events with EventBridge buses and pattern-matching rules, and invoke Lambda handlers on recurring schedules with automatically scoped permissions.

For AWS credential and region setup, see [AWS Overview](./overview.md).

This example uses `valibot` and `@aws-sdk/client-eventbridge`. Install them if your project doesn't have them:

```sh [Terminal]
@pm.add("valibot @aws-sdk/client-eventbridge")
```

Wire a custom event bus, a publisher Lambda that sends `OrderPlaced` events, and a consumer Lambda that matches those events with a pattern rule:

::code-group

```ts [runtime/create-order.ts]
import { EventBridgeClient, PutEventsCommand } from "@aws-sdk/client-eventbridge";
import { $lambda, type LambdaHandler } from "@notation/aws/lambda";
import { ordersBus } from "../infra/orders";

const client = new EventBridgeClient();

export const lambda = $lambda({
  id: "create-order",
  env: () => ({ ORDERS_BUS_NAME: ordersBus.name }),
  policy: () => [ordersBus.grant(["PutEvents"])],
});

export const handler: LambdaHandler<typeof lambda> = async () => {
  await client.send(
    new PutEventsCommand({
      Entries: [
        {
          EventBusName: lambda.env().ORDERS_BUS_NAME,
          Source: "shop",
          DetailType: "OrderPlaced",
          Detail: JSON.stringify({ orderId: "ord_123", total: 149.5 }),
        },
      ],
    }),
  );
};
```

```ts [runtime/fulfil-order.ts]
import { $lambda, eventBridge, type LambdaHandler } from "@notation/aws/lambda";
import { ordersBus } from "../infra/orders";
import { OrderPlaced } from "../shared/schema";

export const lambda = $lambda({
  id: "fulfil-order",
  event: () =>
    eventBridge.bind(ordersBus).defineRule({
      id: "order-placed",
      pattern: { source: ["shop"], "detail-type": ["OrderPlaced"] },
      schema: OrderPlaced,
    }),
});

export const handler: LambdaHandler<typeof lambda> = async (event) => {
  const { detail: order } = await lambda.decode(event);
  console.log("fulfil", order.orderId, order.total);
};
```

```ts [infra/orders.ts]
import { eventBus } from "@notation/aws/event-bridge";

export const ordersBus = eventBus({ id: "orders" });
```

```ts [shared/schema.ts]
import * as v from "valibot";

export const OrderPlaced = v.object({
  orderId: v.string(),
  total: v.number(),
});
```

::

`ordersBus.name` and `ordersBus.arn` are deploy-time output refs (see [Resource Wiring](../../core/outputs-and-contributions.md)), and `eventBridge.bind(ordersBus).defineRule()` provisions the rule and invoke permission automatically.

## Content filtering

Filter events by envelope fields and nested `detail` conditions using `EventPattern`:

```ts [infra/orders.ts]
import { rule, type EventPattern } from "@notation/aws/event-bridge";
import { ordersBus } from "./orders";
import { lambda as highValueOrder } from "../runtime/high-value-order";

const highValuePattern: EventPattern = {
  source: ["shop"],
  "detail-type": ["OrderPlaced"],
  detail: {
    orderId: [{ prefix: "ord_" }],
    total: [{ numeric: [">=", 100] }],
    channel: [{ "anything-but": "test" }],
  },
};

rule({
  id: "high-value-orders",
  bus: ordersBus,
  pattern: highValuePattern,
  target: () => highValueOrder,
});
```

Every specified field must match (AND), and at least one item in each field's array must match (OR). Empty patterns (`{}`) throw at declaration time.

## Infra-owned rules

Use `eventBridge.schema()` in a runtime module with `rule()` in `infra/` to attach multiple rules to one Lambda, target a `lambda()` group, or keep runtime modules free of `infra/` imports:

::code-group

```ts [runtime/record-shipment.ts]
import { $lambda, eventBridge, type LambdaHandler } from "@notation/aws/lambda";
import { OrderShipped } from "../shared/schema";

export const lambda = $lambda({
  id: "record-shipment",
  event: () => eventBridge.schema(OrderShipped),
});

export const handler: LambdaHandler<typeof lambda> = async (event) => {
  const { detail: shipment } = await lambda.decode(event);
  console.log("shipped", shipment.orderId, shipment.carrier);
};
```

```ts [infra/orders.ts]
import { eventBus, rule } from "@notation/aws/event-bridge";
import { lambda as recordShipment } from "../runtime/record-shipment";

export const ordersBus = eventBus({ id: "orders" });

rule({
  id: "order-shipped",
  bus: ordersBus,
  pattern: { source: ["shop"], "detail-type": ["OrderShipped"] },
  target: () => recordShipment,
});
```

```ts [shared/schema.ts]
import * as v from "valibot";

export const OrderShipped = v.object({
  orderId: v.string(),
  carrier: v.string(),
});
```

::

Set `enabled: false` on `rule()` or `defineRule()` to keep the rule provisioned in AWS with `State: "DISABLED"` so it pauses matching events.

## Scheduled rules

Run a Lambda on a recurring `rate()` or UTC `cron()` schedule either inside `$lambda` with `eventBridge.defineSchedule()` or centrally with `schedule()`:

::code-group

```ts [runtime/nightly-digest.ts]
import { $lambda, eventBridge, type LambdaHandler } from "@notation/aws/lambda";
import { rate } from "@notation/aws/event-bridge";

export const lambda = $lambda({
  id: "nightly-digest",
  event: () => eventBridge.defineSchedule({ id: "nightly-digest", schedule: rate(1, "day") }),
});

export const handler: LambdaHandler<typeof lambda> = async (event) => {
  console.log("digest for", event.time);
};
```

```ts [runtime/weekday-report.ts]
import { $lambda, eventBridge, type LambdaHandler } from "@notation/aws/lambda";

export const lambda = $lambda({
  id: "weekday-report",
  event: () => eventBridge.schema(null),
});

export const handler: LambdaHandler<typeof lambda> = async (event) => {
  console.log("report at", event.time);
};
```

```ts [infra/schedule.ts]
import { cron, schedule } from "@notation/aws/event-bridge";
import { lambda as weekdayReport } from "../runtime/weekday-report";

schedule({
  id: "weekday-report",
  schedule: cron("0 9 ? * MON-FRI *"),
  target: () => weekdayReport,
});
```

::

Scheduled rules run on the account's `"default"` event bus. If a schedule's rule was disabled outside Notation, the next deploy enables it again. Because scheduled events have no application `detail` schema, `lambda.decode` is typed as `never` and throws at runtime.

For one occurrence, import `once` from `@notation/aws/event-bridge` and use a date such as `once(new Date("2030-12-31T23:04:00Z"))`. The date must fall on a whole minute between 1970 and 2199 UTC. Notation fixes the year, month and day in a cron rule. Remove the declaration after the scheduled time to delete the rule on your next deploy.

## Default event bus

Call `defaultEventBus()` to subscribe rules to AWS service events on the account's built-in `"default"` event bus without modifying or deleting the bus:

```ts [infra/orders.ts]
import { defaultEventBus } from "@notation/aws/event-bridge";

export const accountBus = defaultEventBus();
```

Repeated calls to `defaultEventBus()` return the same singleton `DefaultEventBusGroup`.

## Invalid event details

For pattern rules, `await lambda.decode(event)` validates `event.detail` directly (without JSON parsing) and throws `DecodeError` (`part: "detail"`) on schema mismatches:

```ts [runtime/fulfil-order.ts]
import { $lambda, DecodeError, eventBridge, type LambdaHandler } from "@notation/aws/lambda";
import { ordersBus } from "../infra/orders";
import { OrderPlaced } from "../shared/schema";

export const lambda = $lambda({
  id: "fulfil-order",
  event: () =>
    eventBridge.bind(ordersBus).defineRule({
      id: "order-placed",
      pattern: { source: ["shop"], "detail-type": ["OrderPlaced"] },
      schema: OrderPlaced,
    }),
});

export const handler: LambdaHandler<typeof lambda> = async (event) => {
  try {
    const { detail: order } = await lambda.decode(event);
    console.log("fulfil", order.orderId, order.total);
  } catch (error) {
    if (error instanceof DecodeError && error.part === "detail") {
      console.error("invalid event detail", error.issues);
      return;
    }
    throw error;
  }
};
```

## Archives, global endpoints, connections and API destinations

Import these low-level classes from `eventBridge` in `@notation/aws/resources`.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production events first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`EventBridgeArchive`](#archive) | Events of a bus that you can replay later | **Untested** |
| [`EventBridgeEndpoint`](#global-endpoint) | An endpoint that fails over between two regions | **Untested** |
| [`EventBridgeConnection`](#connection) | The credentials for an HTTPS API | **Untested** |
| [`EventBridgeApiDestination`](#api-destination) | A URL that rules and pipes can send events to | **Untested** |

Names are fixed, and deploy refuses a name that already exists. AWS doesn't document how an update clears `Description` and some other fields. An archive and an endpoint therefore require them, and need a description that isn't empty.

### Archive

```ts [infra/archive.ts]
import { eventBridge } from "@notation/aws/resources";
import { ordersBus } from "./orders";

export const ordersArchive = new eventBridge.EventBridgeArchive("orders:archive", {
  config: {
    ArchiveName: "orders",
    EventSourceArn: ordersBus.arn,
    Description: "Orders of the last month",
    EventPattern: JSON.stringify({ source: ["shop"] }),
    RetentionDays: 30,
    KmsKeyIdentifier: "arn:aws:kms:eu-north-1:123456789012:key/11111111-2222-3333-4444-555555555555",
  },
});
```

- **The archive needs your own KMS key**, whose policy lets EventBridge use it.
- `RetentionDays` keeps events forever if you leave it out or set it to `0`. **A shorter time can delete older events.**
- **Deleting the archive deletes its events.** Deploy refuses a change of `EventSourceArn`, and can't see whether it differs from your code.
- The resource doesn't start replays.

Deploy needs the permissions `CreateArchive`, `DescribeArchive`, `UpdateArchive` and `DeleteArchive` of `events`.

### Global endpoint

```ts [infra/endpoint.ts]
import { eventBridge } from "@notation/aws/resources";

export const ordersEndpoint = new eventBridge.EventBridgeEndpoint("orders:endpoint", {
  config: {
    Name: "orders",
    Description: "Orders in two regions",
    RoutingConfig: {
      FailoverConfig: {
        Primary: {
          HealthCheck: "arn:aws:route53:::healthcheck/11111111-2222-3333-4444-555555555555",
        },
        Secondary: { Route: "eu-west-1" },
      },
    },
    ReplicationConfig: { State: "ENABLED" },
    EventBuses: [
      { EventBusArn: "arn:aws:events:eu-north-1:123456789012:event-bus/orders" },
      { EventBusArn: "arn:aws:events:eu-west-1:123456789012:event-bus/orders" },
    ],
    RoleArn: "arn:aws:iam::123456789012:role/orders-replication",
  },
});
```

Create the health check, the role and the bus of the second region outside this stage. `RoleArn` is required even if replication is `"DISABLED"`. Deploy waits until the endpoint is active, and after a delete until it is gone.

**Deleting the endpoint loses its ID and URL**, so senders that use them stop working. Read both in the AWS console, because the resource has no outputs for them.

Deploy needs the permissions `CreateEndpoint`, `DescribeEndpoint`, `UpdateEndpoint` and `DeleteEndpoint` of `events`, and `iam:PassRole` for the role.

### Connection

A connection holds the credentials with which EventBridge calls an API. API destinations use it, and so do tasks of Step Functions that call an HTTP endpoint. Set the environment variable `CRM_API_KEY` to the key of the API:

```ts [infra/crm-connection.ts]
import { eventBridge } from "@notation/aws/resources";
import { sources } from "@notation/std/resources";

const apiKey = new sources.Env("crm-api-key", {
  config: { key: "CRM_API_KEY", version: "1" },
});

export const crmConnection = new eventBridge.EventBridgeConnection("crm:connection", {
  config: {
    Name: "crm",
    AuthorizationType: "API_KEY",
    ApiKeyAuthParameters: { ApiKeyName: "x-api-key" },
    ApiKeyValue: apiKey.credentials.value, // <- takes only a credential
  },
});
```

The `AuthorizationType` decides which two parameters the connection needs:

| `AuthorizationType` | Parameters | Secret |
| :--- | :--- | :--- |
| `"API_KEY"` | `ApiKeyAuthParameters` | `ApiKeyValue` |
| `"BASIC"` | `BasicAuthParameters` | `Password` |
| `"OAUTH_CLIENT_CREDENTIALS"` | `OAuthParameters` | `ClientSecret` |

Deploy waits until EventBridge has authorized the connection, and fails with the reason if it can't. Correct the cause and deploy again, and deploy sends the secret once more. The outputs are `ConnectionArn`, and `SecretArn` for the secret in Secrets Manager in which EventBridge keeps the credentials.

- **Change the secret and its `version` together.** EventBridge takes a change of the authorization only with the secret, and deploy has the value only when the credential changes. To change `ApiKeyName`, for example, also set a new `version`. Without `version` or `track`, each deploy sends the secret again, and EventBridge authorizes the connection again.
- **`InvocationHttpParameters` and `OAuthHttpParameters` can't have secrets.** They add headers, query parameters and fields of the body to each request. Notation would store their values in the state as plain text, so each entry needs `IsValueSecret: false`. Put the secret of the API in one of the three parameters above instead. An update could drop HTTP parameters that someone adds outside your code. Deploy therefore refuses to change the authorization if `HeaderParameters`, `QueryStringParameters` or `BodyParameters` has entries and your code doesn't set that list. A list that you set replaces the whole list of the connection. A change from OAuth to another type drops all `OAuthHttpParameters`.
- **For a private API, set `InvocationConnectivityParameters`** to a resource configuration of VPC Lattice. For a private OAuth endpoint, set `ConnectivityParameters`. Remove them to use the public endpoint again. Private connections can take several minutes.
- `Name` can't change. `Description`, `KmsKeyIdentifier` and the HTTP parameters can change but not be removed. `KmsKeyIdentifier` takes the ARN of a key.
- Deploy refuses a name that already exists. It also refuses to change or delete a connection that someone deleted and created again outside your code.
- **Deleting the connection deletes the credentials and loses its ARN.** API destinations that use it can't send events any more. Deploy and destroy ask you to approve this loss first.

Deploy needs the permissions `CreateConnection`, `DescribeConnection`, `UpdateConnection` and `DeleteConnection` of `events`, permissions of `secretsmanager` to create, change and delete the secret, and `iam:CreateServiceLinkedRole` for the first connection of an account.

### API destination

An API destination is an HTTP endpoint that a rule or a pipe can send events to. Set the environment variable `CRM_WEBHOOK_URL` to its URL:

```ts [infra/crm.ts]
import { eventBridge } from "@notation/aws/resources";
import { sources } from "@notation/std/resources";
import { crmConnection } from "./crm-connection";

const crmUrl = new sources.Env("crm-url", {
  config: { key: "CRM_WEBHOOK_URL" },
});

export const crm = new eventBridge.EventBridgeApiDestination("crm", {
  config: {
    Name: "crm",
    Description: "Sends new orders to the CRM",
    ConnectionArn: crmConnection.outputRef("ConnectionArn"),
    InvocationEndpoint: crmUrl.credentials.value, // <- stays out of state
    HttpMethod: "POST",
    InvocationRateLimitPerSecond: 50,
  },
});
```

The output `ApiDestinationArn` is the ARN for the target of a rule or a pipe.

- **The URL can be a secret.** Anyone who has the URL of a webhook with a token can often send to it. Plans, logs and errors never show `InvocationEndpoint`, but **the state stores a URL that you write as plain text in your code**. Always pass the URL of a webhook from a [credential source](../../core/secrets.md#external-sources), as above.
- Deploy can't see that someone changed the URL outside Notation.
- `ConnectionArn` is the output of a [connection](#connection), which holds the credentials for the endpoint.
- `Description` and `InvocationRateLimitPerSecond` are optional. Once set, they can change but not be removed.
- **Deleting the API destination loses its ARN**, and the rules and pipes that use the ARN can't send to it any more. Deploy and destroy ask you to approve this loss first.

Deploy needs the permissions `CreateApiDestination`, `DescribeApiDestination`, `UpdateApiDestination` and `DeleteApiDestination` of `events`.

## Reference

### Bus options

`@notation/aws/event-bridge` exports two bus constructors returning subclasses of `EventBus`: `eventBus({ id })` declares a custom `EventBusGroup` (`id` is `1` to `64` name-safe characters matching `[A-Za-z0-9_-]`; changing `id` replaces the bus), and `defaultEventBus()` returns the singleton `DefaultEventBusGroup` reading the account's `"default"` event bus.

Both expose these properties and helpers:

| Property | Description |
| :--- | :--- |
| `arn` | `OutputRef<string>` resolving to the event bus ARN |
| `name` | `OutputRef<string>` resolving to the event bus name |
| `bus` | Underlying `@notation/aws/resources` `EventBus` or `DefaultEventBus` resource |
| `grant(actions)` | Returns an IAM `Allow` `PolicyStatement` for `events:<action>` on `bus.arn` |

`EventBusAction` accepts `"PutEvents"`.

### Rule options

`rule(config)` and `eventBridge.bind(bus).defineRule(options)` share these options:

| Option | Description |
| :--- | :--- |
| `id` | Required `NameSafe<Id>` string identifying the rule |
| `bus` | Required `EventBus` from `eventBus()` or `defaultEventBus()` on `rule()` |
| `pattern` | Required non-empty `EventPattern` |
| `target` | Required `RuleTarget` thunk or `LambdaGroup` on `rule()` |
| `schema` | Required `StandardSchemaV1` validator for `event.detail` on `defineRule()` |
| `enabled` | Optional `boolean` controlling rule state; defaults to `true` |
| `retry` | Optional `RetryOptions` for failed deliveries to the target Lambda |

`id` must be `1` to `64` name-safe characters, and `target` accepts a `() => lambda` thunk or a `LambdaGroup`. Pass `v.unknown()` to `schema` for arbitrary payloads, and set `enabled: false` to provision the rule in `"DISABLED"` state. `rule()` rejects self-bound `$lambda` targets, scheduled targets (`eventBridge.schema(null)`), and targets declared for other event sources.

### Event pattern structure

`EventPattern` matches envelope fields and nested `detail` properties (`DetailPattern`):

| Field | Description |
| :--- | :--- |
| Envelope fields | `id`, `version`, `time`, `source`, `"detail-type"`, `account`, `region`, and `resources` |
| Detail fields | Nested `detail` object mapping field names to `PatternMatcher[]` or nested `DetailPattern` objects |
| Matchers | `string \| number \| boolean \| null` or content filters such as `{ prefix }`, `{ "anything-but" }`, and `{ numeric }` |

### Retry policy

`RetryOptions` accepts `maxAttempts` (whole number from `0` to `185`, defaulting to `185`) and `maxEventAge` (whole number of seconds from `60` to `86_400`, defaulting to `86_400`). Values outside these integer bounds throw before deployment.

### Schedule options

`schedule(config)` and `eventBridge.defineSchedule(options)` accept:

| Option | Description |
| :--- | :--- |
| `id` | Required `NameSafe<Id>` string keying the rule in state |
| `schedule` | Required `Schedule` built with `rate(value, unit)`, `cron(cronExpression)` or `once(date)` |
| `target` | Required `ScheduleTarget` thunk or `LambdaGroup` on `schedule()` |

`id` must be `1` to `64` name-safe characters, and `target` accepts a `() => lambda` thunk or a `LambdaGroup`. `rate(value, unit)` builds `rate(<value> <unit>)` where `unit` (`RateUnit`) is `"minute" | "minutes" | "hour" | "hours" | "day" | "days"` (singular for `1`, plural for `> 1`) and `value` is a whole number from `1`, and `cron(cronExpression)` builds `cron(<cronExpression>)` using EventBridge's 6-field UTC syntax (`minutes hours day-of-month month day-of-week year`). `schedule()` rejects `$lambda` targets with a detail schema (`eventBridge.schema(schema)`), self-defined schedules or rules, and targets declared for other event sources.

### Handler types

`@notation/aws/lambda` supports both `$lambda`-derived and standalone EventBridge handler types:

| Type | Description |
| :--- | :--- |
| `LambdaHandler<typeof lambda>` | Derives `EventBridgeEvent` and `void \| Promise<void>` from `$lambda` |
| `EventBridgeHandler<TypeDescription, DetailType>` | Standalone rule handler type for `lambda()` |
| `EventBridgeScheduleHandler` | Alias for `EventBridgeHandler<"Scheduled Event", any>` |

`LambdaHandler<typeof lambda>` types `event` as `EventBridgeEvent<string, unknown>` for rules or `EventBridgeEvent<"Scheduled Event", unknown>` for schedules.

### Physical naming

Custom buses generate stage-scoped physical names up to `256` characters, and rules up to `64` characters per bus (see [Physical Names](../../core/physical-names.md)).
