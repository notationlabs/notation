# KV

Provision Cloudflare Workers KV namespaces, share typed key-value access across [Workers](./workers.md) with Blood services, manage deploy-owned keys and contributable JSON documents, and read decoded values in handlers.

Deploying KV resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Workers KV Storage: Edit** permission (see [Cloudflare Overview](./overview.md)).

## Share a namespace between Workers

Use `@derive(notation.cloudflare.Kv)` when Workers own the keys at runtime. Here one handler records page visits while a second handler receives read-only access through a sibling service sharing the same namespace ID:

::code-group

```blood [shared/services.blood]
namespace shop

@derive(notation.cloudflare.Kv)
@notation.cloudflare.Kv(id: "view-counts")
pub service ViewCounts {
    fn get(page: str) -> Option<u64>
    fn put(page: str, count: u64)
}

@derive(notation.cloudflare.Kv)
@notation.cloudflare.Kv(id: "view-counts")
pub service ViewCounts.Read {
    fn get(page: str) -> Option<u64>
}
```

```blood [runtime/views.blood]
namespace shop.runtime.views

@derive(notation.cloudflare.Worker)
pub fn record(page: str) -> u64 needs { shop.ViewCounts } {
    let total = (shop.ViewCounts.get(page) ?? 0) + 1
    shop.ViewCounts.put(page, total)
    total
}

@derive(notation.cloudflare.Worker)
pub fn count(page: str) -> u64 needs { shop.ViewCounts.Read } {
    shop.ViewCounts.Read.get(page) ?? 0
}
```

```blood [infra/app.blood]
namespace shop

pub fn declare_views(options: notation.cloudflare.WorkerOptions) needs { notation.cloudflare.Infra } {
    runtime.views.record.worker(options)
    runtime.views.count.worker(options)
    ViewCounts.kv()
}
```

::

Calling `ViewCounts.kv()` once declares one `cloudflare/kv/KVNamespace` titled `<app>--<stage>--view-counts` and binds it on every Worker that needs `ViewCounts` or `ViewCounts.Read`. The binding name replaces hyphens with underscores (`view_counts`).

The derived `.Live` and `.Sim` layers encode values as JSON and return `.None` when a key is missing. Keep the same value type on both services. In simulation, invalid stored JSON stops the run; in a live Worker, invalid JSON or a failed read stops the request.

Concurrent visit updates can overwrite each other, and KV reads can lag behind writes. Use a [Durable Object](./durable-objects.md) when updates must serialize.

## Bind a KV namespace directly

Declare a namespace with `notation.cloudflare.kv_namespace` when you manage bindings manually or mix deploy-owned keys with runtime reads:

::code-group

```blood [runtime/orders.blood]
namespace shop.runtime.orders

@derive(notation.cloudflare.Worker)
pub fn cached_order(key: str) -> Option<str>
    needs { notation.cloudflare.Env } fails { notation.cloudflare.BadBinding } {
    notation.cloudflare.kv_get("ORDERS_KV", key)?
}
```

```blood [infra/config.blood]
namespace shop.infra

pub fn declare_orders(options: notation.cloudflare.WorkerOptions) needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let orders_kv = notation.cloudflare.kv_namespace(
        id: "orders-kv",
        title: "$prefix--orders-config",
    )
    let api = runtime.orders.cached_order.worker(options)
    api.add_bindings([("ORDERS_KV", .Kv(orders_kv))])
}
```

::

Include the app and stage in `title`. If two stages share a title, the second stateful deploy fails and a [stateless deploy](#stateless-kv) writes to the first stage’s namespace. Binding a `notation.cloudflare.Namespace` automatically creates the deployment dependency so the namespace exists before the Worker uploads.

Removing the namespace declaration from code deletes the namespace and all of its keys on the next deploy.

## Shared JSON documents

Use `Namespace.document<T>` to manage a single JSON document in one KV key while multiple infrastructure modules contribute fields to it. Notation Deploy validates the assembled value against `T` before writing:

::code-group

```blood [shared/orders.blood]
namespace shop

@derive(std.Json)
pub struct Webhooks {
    pub enabled: bool
    pub endpoint_path: str
}

@derive(std.Json)
pub struct OrdersConfig {
    pub features: Map<str, bool>
    pub webhooks: Webhooks
}
```

```blood [infra/config.blood]
namespace shop.infra

pub fn declare_config() -> notation.cloudflare.Document needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let orders_kv = notation.cloudflare.kv_namespace(
        id: "orders-kv",
        title: "$prefix--orders-config",
    )
    let features: Map<str, bool> = Map.new()
    features.insert("checkout", true)
    let initial: Map<str, std.json.Value> = Map.new()
    initial.insert("features", notation.value(features))
    orders_kv.document<shop.OrdersConfig>(
        id: "orders-config",
        key: "orders-config",
        value: .Some(notation.value(initial)),
    )
}
```

```blood [infra/webhooks.blood]
namespace shop.infra

pub fn configure_webhooks(doc: notation.cloudflare.Document) needs { notation.Infra } {
    let features: Map<str, bool> = Map.new()
    features.insert("webhook_retries", true)
    let fields: Map<str, std.json.Value> = Map.new()
    fields.insert("features", notation.value(features))
    fields.insert("webhooks", notation.value(shop.Webhooks {
        enabled: true,
        endpoint_path: "/webhooks/orders",
    }))
    doc.contribute(fields)
}
```

```blood [runtime/orders.blood]
namespace shop.runtime.orders

@derive(notation.cloudflare.Worker)
pub fn config() -> Option<shop.OrdersConfig>
    needs { notation.cloudflare.Env } fails { notation.cloudflare.BadBinding, notation.cloudflare.KvJsonError } {
    notation.cloudflare.read_kv_json<shop.OrdersConfig>("ORDERS_KV", "orders-config", .Some(300))?
}
```

::

`document` declares a `cloudflare/kv/KVJsonValue` resource with ID `cloudflare:kv-json:<id>`, matching the resource identity used in TypeScript projects. [Contributions](../../core/outputs-and-contributions.md) merge nested object fields while keeping scalars and arrays whole. Two contributions assigning different values to the same scalar or array path cause a conflict error.

Deploy validates the complete document against `T` during plan when all outputs are known, and during deploy once dynamic outputs resolve. Non-finite numbers, `__proto__` keys, and encoded payloads larger than 25 MiB are rejected.

## Reading JSON in Workers

Call `notation.cloudflare.read_kv_json<T>(name, key, cache_ttl)` to fetch a key as text, parse it as JSON, and decode it as `T`:

| Outcome | Behavior |
| :--- | :--- |
| Missing key | Returns `.None` |
| Invalid JSON | Fails with `notation.cloudflare.KvJsonError` |
| Schema mismatch | Fails with `notation.cloudflare.KvJsonError` |

Pass `.Some(seconds)` as `cache_ttl` to enable edge caching on reads. When a key contains malformed JSON, `KvJsonError.message` is `"Expected JSON"`. When JSON does not match `T`, `KvJsonError.message` names the failing field and expected shape.

## Raw key resources

Use `Namespace.value` for plain UTF-8 text or `Namespace.json_value<T>` for a single-module JSON key owned by Deploy:

```blood [infra/settings.blood]
orders_kv.value("orders:routes", "routes/v1", "/orders\n/webhooks/orders\n")
orders_kv.json_value<Vec<u64>>("orders:tiers", "pricing/tiers", [5, 10, 20])
```

The first argument is the resource ID, and the second is the KV key name. Keep deploy-owned keys separate from keys written by Workers so the next deploy does not overwrite runtime data.

## Eventual consistency

Cloudflare Workers KV propagates writes asynchronously across edge locations:

- **Deploy-time confirmation** – Create and update check the key list to avoid cached misses, then poll Cloudflare up to 30 times at 2-second intervals until reads return the written value.
- **Runtime windows** – Worker reads can miss new keys or observe stale values for up to roughly 60 seconds after writes.

Cloudflare caps each KV value at 25 MiB. Store larger blobs in [R2](./r2.md).

## Stateless KV

With `stateless: true`, declare a namespace and raw text keys with `ns.value(...)`. JSON documents require state. Deploy uses the existing namespace with the exact title, even one created outside Notation. It fails if the title is ambiguous and creates a namespace if none matches. **Deploy overwrites an existing key if the text differs.**

Run one writer at a time. Changing the title leaves the old namespace in place. Delete retired keys and namespaces in Cloudflare.

## Change or delete a namespace

With a state store, updating `title` renames the namespace in place while keeping its `NamespaceId` and keys.

Cloudflare fixes the account and jurisdiction at creation. Deploy refuses to adopt an existing namespace with the same title and blocks replacements that change `CLOUDFLARE_ACCOUNT_ID` or `jurisdiction`. To change the jurisdiction, remove the namespace declaration and deploy, then add it back and deploy again. Removing a namespace or running `notation destroy --live` deletes all keys, including values written by Workers.

If a previous deploy stopped partway while creating the namespace, inspect the namespace in Cloudflare before deleting it and running deploy again.

## Replacing a managed key

In a stateful deployment, changing the key creates the new value before deleting the old key. Forcing a replacement at the same key with `--replace` leaves a gap while that key is absent. Edit the value in place if you only need to change its contents.

If Cloudflare rate limits a create, Notation checks the key again before retrying. If another writer claimed it, inspect the value and confirm who owns the key before removing it.

## Reference

### Kv derive

Attach `@derive(notation.cloudflare.Kv)` and `@notation.cloudflare.Kv(id: "<id>")` to a `pub service` whose operations are `fn get(key: str) -> Option<T>`, `fn put(key: str, value: T)`, or either one alone, where `T: std.Json`.

| Generated item | Description |
| :--- | :--- |
| `{T}.Sim` | Layer implementing `get` and `put` against `notation.Sim` |
| `{T}.Live` | Layer implementing `get` and `put` against `notation.cloudflare.Env` |
| `{T}.kv()` | Declares the namespace once and offers its binding to the service |

The service `id` must be 1 to 64 ASCII letters, digits, hyphens, or underscores. Sibling services nested inside the same outer service share the same namespace ID and binding name.

### Namespace options

`notation.cloudflare.kv_namespace(options: NamespaceOptions) -> Namespace` declares `cloudflare/kv/KVNamespace`, deriving `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and computing `NamespaceId`:

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, 1 to 64 bytes |
| `title` | Required mutable namespace title, unique in the account |
| `jurisdiction` | Optional immutable `KvJurisdiction` for data residency |

`title` must be 1 to 512 Unicode code points and is case-sensitive. `KvJurisdiction` accepts `.Eu`, `.Fedramp`, or `.Us`. `notation plan --live` compares `title` and detects missing namespaces, skipping `jurisdiction` drift checks.

### Key and document methods

| Method | Description |
| :--- | :--- |
| `ns.value(id, key, text)` | Declares `cloudflare/kv/KVValue` with raw UTF-8 text |
| `ns.json_value<T>(id, key, value)` | Declares `cloudflare/kv/KVJsonValue` with sorted-key JSON |
| `ns.document<T>(options)` | Declares `cloudflare:kv-json:<id>` and validates the assembled `T` |
| `doc.contribute<T>(fields)` | Merges partial object fields into the document's `Value` |

`ns.document` accepts `KvJsonOptions`:

| Option | Description |
| :--- | :--- |
| `id` | Required ID suffix, 1 to 64 ASCII letters, digits, hyphens, or underscores |
| `key` | Required immutable KV key name inside the namespace |
| `value` | Optional initial `std.json.Value` document subset |

Every KV key must be 1 to 512 bytes after URL percent-encoding, cannot contain NUL, LF, or CR, and cannot be `"."` or `".."`. Values are capped at 25 MiB. A stateful create refuses to overwrite an existing key, and changing a key name or namespace creates the new key before deleting the old key.

### Runtime helpers

All runtime KV helpers require `needs { notation.cloudflare.Env }`:

| Function | Description |
| :--- | :--- |
| `notation.cloudflare.kv_get(name, key, cache_ttl)` | Reads optional text; fails with `notation.cloudflare.BadBinding` |
| `notation.cloudflare.kv_put(name, key, value)` | Writes a UTF-8 string value |
| `notation.cloudflare.kv_delete(name, key)` | Deletes a key from the namespace |
| `notation.cloudflare.read_kv_json<T>(name, key, cache_ttl)` | Reads and decodes JSON; fails with `BadBinding` or `KvJsonError` |

`cache_ttl` is `Option<u64>` and defaults to `.None`. `notation.cloudflare.KvJsonError` exposes two fields:

| Field | Description |
| :--- | :--- |
| `key` | KV key that failed parsing or decoding |
| `message` | Error message naming the JSON or field failure |

`notation.cloudflare.Env.Sim` supports `kv_get`, `kv_put`, and `kv_delete` on bound `kv_namespace` bindings during local simulation.

### Permissions

| Resource | Permission |
| :--- | :--- |
| `KVNamespace` | Workers KV Storage: Edit |
| `KVValue` | Workers KV Storage: Edit |
| `KVJsonValue` | Workers KV Storage: Edit |
