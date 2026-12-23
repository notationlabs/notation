# Functions

A derive on a function lets infra code declare it:

| Derive | Runs on | Declare it with | Returns |
|---|---|---|---|
| `@derive(aws.Lambda)` | AWS Lambda | `checkout.lambda(..)` | `aws.Function<E>` |
| `@derive(cloudflare.Worker)` | Cloudflare Workers, on a workers.dev URL | `views.worker(..)` | `cloudflare.Endpoint<E>` |

`E` is the type of the last parameter. The function's name is its ID.

## Events and results

The event and the result are JSON, so their types derive `std.Json`:

```blood
@derive(std.Json)
pub struct Order {
    pub id: str
    pub item: str
}
```

## Resources

Every parameter before the event is a resource. The derive turns those parameters into the fields that the declaration takes:

```blood
@derive(cloudflare.Worker)
pub fn views(
    counts: cloudflare.Kv<u64>,
    visit: Visit,
) -> u64 needs { cloudflare.Kv.Read, cloudflare.Kv.Write } {
    let count = (counts.get(visit.page) ?? 0) + 1
    counts.put(visit.page, count)
    count
}
```

```blood
views.worker(.{ counts }, .{
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
})
```

If you leave out `counts`, or pass a store of another type, the infra code doesn't compile.

A Lambda function takes AWS resources, and a Worker takes Cloudflare resources. A Lambda function with a `cloudflare.Kv` parameter doesn't compile.

## Lambda options

To set options, declare the function with `lambda_with`:

```blood
ship.lambda_with(.{}, .{ timeout: .Some(30), memory: .Some(256) })
```

| Option | Unit | Lambda's default |
|---|---|---|
| `timeout` | Seconds | 3 |
| `memory` | Megabytes | 128 |

## Worker options

The second argument of `views.worker` is a `cloudflare.WorkerOptions`. Its `compatibility_date` is required, and Cloudflare runs the Worker as its runtime behaved on that date. If you leave the date out, the infra code doesn't compile.

Workers can share the same options:

```blood
let options = cloudflare.WorkerOptions {
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
}
views.worker(.{ counts }, options)
search.worker(.{}, options)
```
