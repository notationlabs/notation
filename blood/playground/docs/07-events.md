# :eventbridge: Events

EventBridge sends an event to every function that subscribes to it. The function that publishes the event doesn't know them.

An event bus is a service. Each operation is an event, and its parameter is the detail of the event:

```blood
@derive(aws.EventBus)
@aws.EventBus(id: "order-events")
pub service OrderEvents {
    fn order_placed(order: Order)
    fn order_shipped(shipment: Shipment)
}
```

## Publish

A function that needs the service can publish its events:

```blood
orders.OrderEvents.order_placed(order)
```

In EventBridge, this event has the source `orders`, from the service's namespace, and the detail type `OrderPlaced`.

## Subscribe

Infra code declares the bus, and subscribes functions to its events:

```blood
let events = OrderEvents.event_bus()
events.order_placed.subscribe(runtime.fulfil.lambda())
events.order_shipped.subscribe(runtime.tell_customer.lambda())
```

`fulfil` must take only an `Order`. Otherwise the infra code doesn't compile.

## Patterns

A function can subscribe to only some of the events. `@derive(aws.Detail)` on `Order` writes `Order.pattern`, which has an option for each field. Here `review` gets orders of at least £500 from outside Great Britain:

```blood
events.order_placed
    .matching(Order.pattern(
        total: .AtLeast(50000),
        address: Address.pattern(country: .IsNot("GB")),
    ))
    .subscribe(runtime.review.lambda())
```

## Events from AWS

AWS services send events to the account's own bus. `Label` is a struct with the fields of the detail that the function uses:

```blood
let uploads = aws.default_event_bus().event<Label>(
    source: "aws.s3",
    detail_type: "Object Created",
)
uploads.subscribe(
    runtime.print_label.lambda(),
    in_region: .Is("eu-west-2"),
    resources: .StartsWith("arn:aws:s3:::orders-"),
)
```

A subscription can filter `event_id`, `version`, `time`, `account`, `in_region` and `resources`. Use `.Exists(true)` to require a field, or `.Matches(..)` for a list of EventBridge filters in JSON. To match several sources or detail types with one rule, pass the whole JSON pattern to `bus.rule(function, pattern)`.

## Schedules

A schedule calls a function that takes nothing, or an `aws.Tick`, which has the time:

```blood
aws.rate(1, .Day).subscribe(runtime.digest.lambda())
aws.cron("0 9 ? * MON-FRI *").subscribe(runtime.report.lambda())
```

The times of `cron` are in UTC. For a single minute, use `aws.once(at).subscribe(runtime.report.lambda())`. Give it a `std.time.Timestamp` with zero seconds and fractions. Both CLIs convert it to a [cron rule](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-scheduled-rule-pattern.html) with a fixed day, month and year in UTC. The rule stays in the graph until you remove it.
