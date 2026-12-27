# EventBridge

The orders app publishes an event once. Fulfilment needs every order. A reviewer only needs large international orders. EventBridge decides which subscribers to call.

## Publish a typed event

The service declares the event names and the type of each event's detail.

::code-group

```blood [shared/events.blood]
namespace orders

/// What happens to orders.
@derive(aws.EventBus)
@aws.EventBus(id: "order-events")
pub service OrderEvents {
    fn order_placed(order: Order)
    fn order_shipped(shipment: Shipment)
}
```

```blood [runtime/api.blood]
/// Takes an order, and tells the rest of the app about it.
@derive(aws.Lambda)
pub fn place(
    customer: orders.Customer,
    basket: orders.Basket,
) -> orders.Order needs { orders.OrderEvents } {
    let order = orders.Order {
        customer: customer.sub.clone(),
        total: basket.total,
        address: basket.address.clone(),
    }
    orders.OrderEvents.order_placed(order)
    order
}
```

::

The call to `order_placed` publishes the source `orders` and the detail type `OrderPlaced`. Keep these values stable when other applications subscribe to the same events.

## Subscribe

```blood [infra/orders.blood]
let events = OrderEvents.event_bus()
events.order_placed.subscribe(runtime.fulfil.lambda())
events.order_placed
    .matching(Order.pattern(total: .AtLeast(50000), address: Address.pattern(country: .IsNot("GB"))))
    .subscribe(runtime.review.lambda(), retry: .Some(.{ attempts: 3 }))
events.order_shipped.subscribe(runtime.tell_customer.lambda())
```

The first subscription delivers the detail to `fulfil`. The function must take an `Order`. Fulfilment publishes `OrderShipped`, which delivers a `Shipment` to `tell_customer`.

`@derive(aws.Detail)` on the order and address types generates the pattern constructors. An order with a total of at least 50,000 and a country other than GB also goes to `review`. The retry option controls delivery to the target. A target can receive the same event more than once.

Set `enabled: false` to keep a rule without delivering events. Use an explicit `id: .Some("review-abroad")` to give a rule a stable name when several rules call the same function.

## Receive an AWS event

Use the default bus to listen for events from AWS services. Declare only the fields of the detail that the handler reads.

```blood [infra/orders.blood]
let labels = aws.default_event_bus().event<Label>(source: "aws.s3", detail_type: "Object Created")
labels.subscribe(runtime.print_label.lambda(), id: .Some("label-created"))
```

A subscription can filter `event_id`, `version`, `time`, `account`, `in_region` and `resources`. For example, `in_region: .Is("eu-west-2")` selects the region. Use `.Exists(true)` to require a field. For a complete JSON pattern covering several sources or detail types, use `bus.rule(function, pattern)`.

Try the rule locally in `blood/examples/orders`.

```sh [Terminal]
sim event default '{"source":"aws.s3","detail-type":"Object Created","detail":{"object":{"key":"invoice.pdf"}}}'
```

## Schedules

A schedule calls a function that takes no arguments or one `aws.Tick`. Its `id` identifies the event and its `time` gives the scheduled UTC time.

::code-group

```blood [infra/orders.blood]
aws.rate(1, .Day).subscribe(runtime.digest.lambda())
aws.cron("0 9 ? * MON-FRI *").subscribe(runtime.report.lambda(), id: .Some("weekday-report"))
```

```blood [runtime/schedules.blood]
namespace orders.runtime

@derive(aws.Lambda)
pub fn digest(tick: aws.Tick) -> str {
    "the orders of the day before ${tick.time}"
}

@derive(aws.Lambda)
pub fn report() -> str {
    "good morning"
}
```

::

`rate` counts intervals. `cron` takes six fields in UTC. Use `?` for either the day of the month or the day of the week. A function with two schedules needs distinct schedule IDs.

For one occurrence, use `aws.once(at).subscribe(runtime.report.lambda())`. Supply a `std.time.Timestamp` on a whole minute between 1970 and 2199 UTC. Both engines use an [EventBridge cron rule](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-scheduled-rule-pattern.html) with the year, month and day fixed. Remove the rule from your app when you no longer need it.

Run `sim tick digest 2030-12-24T09:00:00Z` to check the digest without waiting.
