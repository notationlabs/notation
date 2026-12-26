# :kv: Stores

A Workers KV namespace is a service with the operations `get` and `put`:

```blood
@derive(cloudflare.Kv)
@cloudflare.Kv(id: "view-counts")
pub service ViewCounts {
    fn get(page: str) -> Option<u64>
    fn put(page: str, count: u64)
}
```

The values are `u64`, so a function doesn't parse them. `get` returns `.None` if the key has no value.

Infra code declares the store:

```blood
ViewCounts.kv()
```

A Worker that needs the service can read and write:

```blood
let total = (shop.ViewCounts.get(visit.page) ?? 0) + 1
shop.ViewCounts.put(visit.page, total)
```

The shop stores the count as JSON, so the TypeScript Worker can read it too. This counter is approximate. Concurrent visits can overwrite each other, and [KV reads can return an older value](https://developers.cloudflare.com/kv/api/read-key-value-pairs/).

## Read-only access

A service inside another one uses the same store, so it has the same ID. `ViewCounts.Read` has only `get`:

```blood
@derive(cloudflare.Kv)
@cloudflare.Kv(id: "view-counts")
pub service ViewCounts.Read {
    fn get(page: str) -> Option<u64>
}
```

A Worker that only reads needs the inner service:

```blood
@derive(cloudflare.Worker)
pub fn count(page: str) -> u64 needs { shop.ViewCounts.Read } {
    shop.ViewCounts.Read.get(page) ?? 0
}
```

If `count` calls `put`, it doesn't compile:

```text
rejected dot_call: no method `put` on `shop.ViewCounts.Read` (available: `get`)
```

`ViewCounts.kv()` declares the store for both services, so the infra code doesn't change. The name `Read` isn't special. The operations in the service decide what a function can do.

Give both services the same type of value, because Blood doesn't compare them. If a value has another type, `get` stops the function.
