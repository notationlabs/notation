# Amazon EventBridge

Route application and AWS service events with EventBridge buses and typed pattern rules, and invoke Lambda handlers on recurring or one-time schedules with Notation Deploy.

For project setup, AWS credentials, and IAM deploy permissions, see [AWS Overview](./overview.md).

Declare an event bus service in `shared/`, a publisher and consumer Lambda in `runtime/`, and connect subscribers in `infra/`:

::code-group

```blood [shared/events.blood]
namespace orders

@derive(std.Json, notation.aws.Detail)
@std.Json(rename_all: "camelCase")
pub struct Address {
    pub street: str
    pub country: str
}

@derive(std.Json, notation.aws.Detail)
pub struct Order {
    pub customer: str
    pub total: u64
    pub address: Address
}

@derive(std.Json)
pub struct Shipment {
    pub customer: str
    pub carrier: str
}

@derive(notation.aws.EventBus)
@notation.aws.EventBus(id: "order-events")
pub service OrderEvents {
    fn order_placed(order: Order)
    fn order_shipped(shipment: Shipment)
}
```

```blood [runtime/orders.blood]
namespace orders.runtime

/// Publishes an OrderPlaced event to the bus.
@derive(notation.aws.Lambda)
pub fn place(order: orders.Order) -> orders.Order needs { orders.OrderEvents } {
    orders.OrderEvents.order_placed(order)
    order
}

/// Fulfils every placed order.
@derive(notation.aws.Lambda)
pub fn fulfill(order: orders.Order) -> str {
    "fulfill ${order.customer}"
}

/// Reviews large international orders.
@derive(notation.aws.Lambda)
pub fn review(order: orders.Order) -> str {
    "review ${order.customer} (${order.total})"
}
```

```blood [infra/orders.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let events = OrderEvents.event_bus()
    events.order_placed.subscribe(runtime.fulfill.lambda())
    events.order_placed
        .matching(Order.pattern(
            total: .AtLeast(50000),
            address: Address.pattern(country: .IsNot("GB")),
        ))
        .subscribe(
            runtime.review.lambda(),
            retry: .Some(.{ attempts: 3 }),
        )
}
```

::

Each service operation becomes an EventBridge event whose detail type is the PascalCase operation name – `order_placed` becomes `OrderPlaced` – and whose `source` is the first segment of the service's full path (`orders`). Keep both stable when external applications match the same events.

Calling `OrderEvents.event_bus()` creates the custom bus and injects its name and `events:PutEvents` permission into every Lambda with `needs { orders.OrderEvents }`. Use `OrderEvents.default_event_bus()` instead to publish onto the account's built-in `"default"` bus.

When `OrderEvents.Live` encounters an empty bus name or an `ErrorCode` in `PutEvents`, it logs the error to stderr and aborts the invocation so Lambda reports the call as failed.

## Filter events with typed patterns

Deriving `notation.aws.Detail` on a struct generates `{Struct}.Pattern` and `{Struct}.pattern(...)` constructors matching EventBridge content filters. Every field given in a pattern must match (AND), and items inside a matcher list match with OR.

Deploy validates every field name against the struct's JSON encoding, checking `snake_case`, `camelCase`, `PascalCase`, and `kebab-case` as well as forwarded `@std.Json(rename: "...")` attributes. Unknown field names are refused before deployment because EventBridge would otherwise accept a rule that matches nothing.

Call `.matching(...)` once per event handle; calling it twice on the same event is refused at plan time. Pass `enabled: false` on `subscribe()` to keep a rule deployed in `"DISABLED"` state. Set `id: .Some("review-abroad")` to assign a stable rule ID when several rules target the same Lambda.

## Subscribe to AWS service events

Call `notation.aws.default_event_bus()` to read the account's built-in `"default"` event bus without modifying or deleting it. Declare a struct containing only the detail fields your handler reads, then subscribe with `.event<T>(...)`:

```blood [infra/uploads.blood]
namespace orders

@derive(std.Json)
pub struct Upload {
    pub object: UploadObject
}

@derive(std.Json)
pub struct UploadObject {
    pub key: str
}

pub fn infra() needs { notation.aws.Infra } {
    let uploads = notation.aws.default_event_bus().event<Upload>(
        source: "aws.s3",
        detail_type: "Object Created",
    )
    uploads.subscribe(runtime.process_upload.lambda(), id: .Some("upload-created"))
}
```

Pass envelope filters such as `in_region: .Is("eu-west-2")` or `account: .Exists(true)` directly to `subscribe()`. When a rule must match multiple sources or detail types, pass a raw JSON pattern object to `bus.rule(function, pattern)`:

```blood [infra/custom_rule.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let bus = notation.aws.event_bus(id: "partner-events")
    let pattern = std.json.Value.parse("""
        {"source":["partner.a","partner.b"],"detail-type":["InvoiceIssued"]}
    """) ?? .Null
    bus.rule(runtime.ingest.lambda(), pattern, id: .Some("partner-invoices"))
}
```

Test a rule locally against the default bus with `sim`:

```sh [Terminal]
sim event default '{"source":"aws.s3","detail-type":"Object Created","detail":{"object":{"key":"invoice.pdf"}}}'
```

## Schedules

Schedule a Lambda that takes no arguments or one `notation.aws.Tick` parameter using `notation.aws.rate()`, `notation.aws.cron()`, or `notation.aws.once()`:

::code-group

```blood [runtime/schedules.blood]
namespace orders.runtime

@derive(notation.aws.Lambda)
pub fn digest(tick: notation.aws.Tick) -> str {
    "digest for ${tick.time}"
}

@derive(notation.aws.Lambda)
pub fn report() -> str {
    "good morning"
}
```

```blood [infra/schedules.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    notation.aws.rate(1, .Day).subscribe(runtime.digest.lambda())
    notation.aws.cron("0 9 ? * MON-FRI *").subscribe(
        runtime.report.lambda(),
        id: .Some("weekday-report"),
    )
}
```

::

Scheduled rules always live on the account's `"default"` event bus. When a single function has two schedules, give each schedule a distinct `id`.

For a one-time invocation, pass a `std.time.Timestamp` on a whole minute between 1970 and 2199 UTC to `notation.aws.once(at)`. Deploy emits a cron rule with the year, month, and day fixed in UTC. Remove the declaration after the scheduled time to delete the rule on the next deploy.

Trigger a schedule locally without waiting:

```sh [Terminal]
sim tick digest 2030-12-24T09:00:00Z
```

## Reference

### Derive outputs

`@derive(notation.aws.EventBus)` with `@notation.aws.EventBus(id: "...")` on a top-level service generates:

| Item | Description |
| :--- | :--- |
| `{Service}.Bus` | Struct holding an `notation.aws.Event<T>` field for each operation |
| `{Service}.Sim` | Simulator layer emitting a `Publish` effect |
| `{Service}.Live` | Live Lambda layer calling `AWSEvents.PutEvents` |
| `{Service}.event_bus()` | Declares a custom bus and offers its name and `events:PutEvents` grant |
| `{Service}.default_event_bus()` | Uses the account `"default"` bus and offers its name and `events:PutEvents` grant |

Each operation must take exactly one struct parameter and return `()`. The live layer reads the bus name from the environment variable formed by replacing `-` with `_` in the bus `id`.

### Bus constructors and methods

`notation.aws.event_bus(notation.aws.EventBusOptions { id })` declares a custom bus, and `notation.aws.default_event_bus()` returns the singleton handle for `"default"`. Both return `notation.aws.Bus`:

| Method | Description |
| :--- | :--- |
| `bus.arn()` | Output reference for the event bus `Arn` |
| `bus.name()` | Output reference for the event bus `Name` |
| `bus.grant_put_events()` | IAM `Allow` statement for `events:PutEvents` on the bus ARN |
| `bus.event<T>(source, detail_type)` | Creates an `notation.aws.Event<T>` handle for external or AWS events |
| `bus.rule(function, pattern, options)` | Declares a rule from a raw JSON pattern object |

### Event methods

`notation.aws.Event<T>` represents one typed event stream on a bus:

| Method | Description |
| :--- | :--- |
| `event.matching(pattern)` | Attaches one `notation.aws.Pattern<T>` filter on `detail` |
| `event.subscribe(function, options)` | Creates the rule and `LambdaPermission` targeting `function` |

### Rule and retry options

`notation.aws.RuleOptions` configures `event.subscribe()` and `bus.rule()`:

| Option | Description |
| :--- | :--- |
| `id` | Logical rule ID overriding the generated default |
| `enabled` | Sets rule state to `"ENABLED"` when `true` or `"DISABLED"` when `false` |
| `retry` | Optional `notation.aws.RetryOptions` for delivery retries |
| `event_id` | `notation.aws.Text` filter on envelope `id` |
| `version` | `notation.aws.Text` filter on envelope `version` |
| `time` | `notation.aws.Text` filter on envelope `time` |
| `account` | `notation.aws.Text` filter on envelope `account` |
| `in_region` | `notation.aws.Text` filter on envelope `region` |
| `resources` | `notation.aws.Text` filter on envelope `resources` |

Without `id`, `event.subscribe()` derives `<kebab-detail-type>-<function-id>`, and `bus.rule()` uses `<function-id>`. `enabled` defaults to `true`. `notation.aws.RetryOptions` accepts `attempts` from `0` to `185` and `age` from `60` to `86400` seconds, defaulting to `185` attempts and `86400` seconds.

### Detail pattern matchers

`@derive(notation.aws.Detail)` maps each supported struct field to a matcher type:

| Field type | Matcher type |
| :--- | :--- |
| Text | `notation.aws.Text` |
| Numeric scalars | `notation.aws.Number<T>` |
| Booleans and unit-only enums | `notation.aws.Choice<T>` |
| Nested structs with Detail derive | `{Nested}.Pattern` |

`Option<T>` and `Vec<T>` unwrap to the matcher for `T`. Maps and enums with payloads are skipped.

Available variants across matcher enums:

| Variant | Description |
| :--- | :--- |
| `.Any` | Matches any value and omits the field from the pattern |
| `.Exists(bool)` | Matches presence or absence of the field |
| `.Matches(values)` | Supplies raw EventBridge matcher JSON values |
| `.Is(value)` | Matches equality on `Text`, `Number`, or `Choice` |
| `.OneOf(values)` | Matches any value in the list |
| `.IsNot(value)` | Excludes a single value via `anything-but` |
| `.NoneOf(values)` | Excludes all values in the list via `anything-but` |
| `.StartsWith(str)` | Prefix match on `Text` |
| `.EndsWith(str)` | Suffix match on `Text` |
| `.Like(str)` | Wildcard match on `Text` |
| `.Above(n)` | Strict greater-than numeric comparison |
| `.AtLeast(n)` | Greater-than-or-equal numeric comparison |
| `.Below(n)` | Strict less-than numeric comparison |
| `.AtMost(n)` | Less-than-or-equal numeric comparison |
| `.Between { from, to }` | Inclusive numeric range comparison |

### Schedule helpers

Schedule builders return `notation.aws.Schedule`, which subscribes functions taking `()` or `notation.aws.Tick`:

| Helper | Description |
| :--- | :--- |
| `notation.aws.rate(value, unit)` | Builds `rate(...)` for `.Minute`, `.Hour`, or `.Day` |
| `notation.aws.cron(expression)` | Builds a 6-field UTC `cron(...)` expression |
| `notation.aws.once(timestamp)` | Builds a one-time UTC `cron(...)` expression |
| `notation.aws.Tick` | Payload struct with `id: str` and `time: str` |
| `schedule.subscribe(function, options)` | Declares the scheduled rule on `"default"` |

`value` in `notation.aws.rate()` must be greater than `0`. `notation.aws.cron()` requires six space-separated fields with `?` in exactly one of the day-of-month or day-of-week positions. `notation.aws.once()` requires a whole minute between `1970` and `2199` UTC. `notation.aws.ScheduleOptions` accepts `id: Option<str>` and `enabled: bool`, defaulting `enabled` to `true`.
