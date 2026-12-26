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

## Keys managed by deploy

Declare a namespace and individual keys when the values belong to the app's configuration.

```blood
let settings = cloudflare.kv_namespace(id: "settings", title: "shop-settings")
settings.value("currency", "display/currency", "GBP")
settings.json_value<Vec<u64>>("prices", "display/prices", [5, 10, 20])
```

The first argument to each method is the resource ID. The second is the key inside KV. Deploy can restore a changed value, so give the Worker its own keys for data that changes at runtime.

## R2

```blood
let photos = cloudflare.r2_bucket(
    id: "photos",
    name: "shop-photos",
    jurisdiction: .Eu,
    location_hint: .Some("weur"),
)
photos.lifecycle_rule(
    id: "expire-previews", rule_id: "previews", enabled: true,
    prefix: .Some("previews/"), delete_objects: .Some(.Age(604800)),
)
```

The rule deletes objects under `previews/` after seven days. Ages are in seconds. A rule can also move objects to Infrequent Access or abort incomplete multipart uploads.

A bucket stays private unless you enable access. `photos.public_access("preview-url")` enables the r2.dev address and returns a reference to its URL. For a custom domain use `photos.custom_domain(id: "cdn", domain: "cdn.example.com", zone_id: zone, enabled: true)`.

## Durable Objects

Give a namespace a stable ID and the name of its exported class. The Worker that exports that class hosts the objects. Other Workers can bind the same namespace.

```blood
let carts = cloudflare.durable_object(id: "carts", class_name: "Cart")
let host = cloudflare.worker("orders", .File("orders.mjs"),
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    bindings: [("CARTS", .DurableObject(carts))],
    url: false,
)
home.add_bindings([("CARTS", .DurableObject(carts))])
```

Here `orders.mjs` exports `Cart` by name. The CLI uses the TypeScript [build tools](/docs/config) to read the module's exports. The home Worker can call `cloudflare.object_fetch("CARTS", "alice", url, request)?` to send a request to Alice's cart.

Keep the ID `carts` when renaming the class. To move the namespace, deploy the destination Worker first. Then move the class export to it and keep the binding on both Workers. Rename and move in separate deploys. Deploy checks the old host's name in state before transferring its objects.

Deploy refuses to delete a protected namespace or its host. To allow removal, first deploy the namespace with `protect: false` while its Worker still hosts it. A later deploy can then remove it. `destroy` deletes the entire deployment, including protected namespaces.
