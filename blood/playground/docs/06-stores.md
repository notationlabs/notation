# :kv: Stores

A Workers KV namespace is a service with the operations `get` and `put`:

```blood
@derive(cloudflare.Kv)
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

A service can have only one of the operations. Two services can't share a store yet, so there is no way to let one Worker write and another only read.
