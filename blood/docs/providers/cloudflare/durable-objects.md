# Durable Objects

Declare Durable Objects in Blood with `@derive(notation.cloudflare.Object)` to colocate SQLite-backed state, request handlers, and typed RPC methods inside a hosting Worker. Notation Deploy manages storage migrations across class renames and host transfers and blocks accidental deletion by default.

Durable Objects run inside [Workers](./workers.md) and require `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` with `Workers Scripts: Edit` (see [Cloudflare Overview](./overview.md)).

## Define a class and its host

Write an object handler that needs `notation.cloudflare.Storage`, declare it on its hosting Worker with `.object(...)`, and bind the returned `DurableObject` handle on any Worker that calls it:

::code-group

```blood [shared/cart.blood]
namespace shop

@derive(std.Json)
pub struct LineItem {
    pub sku: str
    pub quantity: u64
}
```

```blood [runtime/cart.blood]
namespace shop.runtime

@derive(notation.cloudflare.Object)
pub fn add_item(item: shop.LineItem) -> u64
    needs { notation.cloudflare.Storage } fails { notation.cloudflare.BadStorage } {
    let next = (notation.cloudflare.storage_get<u64>(item.sku)? ?? 0) + item.quantity
    notation.cloudflare.storage_put(item.sku, next)
    next
}

@derive(notation.cloudflare.Worker)
pub fn api(order_id: str, request: notation.Request) -> notation.Response
    needs { notation.cloudflare.Env } fails { notation.cloudflare.BadBinding } {
    notation.cloudflare.object_fetch("CARTS", order_id, "https://carts.local/", request)?
}
```

```blood [infra/cart.blood]
namespace shop

pub fn infra() needs { notation.cloudflare.Infra } {
    let carts = runtime.add_item.object(
        id: "carts",
        class_name: "Cart",
        host: "api",
    )
    let _ = runtime.api.worker(
        id: .Some("api"),
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        bindings: [("CARTS", .DurableObject(carts))],
    )
}
```

::

Here `carts` is the namespace ID tracked in deployment state, `Cart` is the exported class name, and `api` is the hosting Worker ID. The binding name `CARTS` belongs to each calling Worker.

`api` has a public `workers.dev` URL by default, so validate caller identity before accepting writes to user-owned objects. Inside an object handler, `notation.cloudflare.object_name()` returns the name passed to `object_fetch` or `send_to` as `Option<str>`.

## Store key-value and SQLite data

Use key-value helpers for simple records stored by key:

- `notation.cloudflare.storage_get<T>(key)?` – Returns `Option<T>`, or fails with `notation.cloudflare.BadStorage` if an existing value cannot decode as `T`
- `notation.cloudflare.storage_put(key, value)` – Stores a JSON-serializable value
- `notation.cloudflare.storage_delete(key)` – Deletes a key and returns whether it existed
- `notation.cloudflare.storage_list<T>(prefix)?` – Returns `Map<str, T>` matching an optional prefix

Every namespace uses SQLite-backed storage. Define a row struct deriving `std.Json` and bind `?` parameters in order with `notation.cloudflare.sql<T>`:

```blood [runtime/cart.blood]
@derive(std.Json)
pub struct VisitRow {
    pub page: str
    pub hits: u64
}

pub fn popular_pages(minimum: u64) -> Vec<VisitRow>
    needs { notation.cloudflare.Storage } fails { notation.cloudflare.BadStorage } {
    notation.cloudflare.sql<VisitRow>(
        "SELECT page, hits FROM visits WHERE hits >= ? ORDER BY hits DESC",
        [notation.value(minimum)],
    )?
}
```

Key-value entries and SQLite tables are separate inside the same Durable Object.

## Cross-Worker RPC

Attach typed RPC methods to a Durable Object with `@derive(notation.cloudflare.Rpc)` and pass them via `methods` on `.object(...)`. Any Worker binding the namespace can invoke those methods without re-exporting the class:

::code-group

```blood [runtime/cart.blood]
@derive(notation.cloudflare.Rpc)
pub fn quantity(sku: str) -> u64
    needs { notation.cloudflare.Storage } fails { notation.cloudflare.BadStorage } {
    notation.cloudflare.storage_get<u64>(sku)? ?? 0
}
```

```blood [runtime/fulfillment.blood]
namespace shop.runtime

@derive(notation.cloudflare.Worker)
pub fn stock_check(order_id: str, sku: str) -> u64
    needs { notation.cloudflare.Env } fails { notation.cloudflare.BadBinding } {
    quantity.call(sku).send_to("CARTS", order_id)?
}
```

```blood [infra/cart.blood]
let carts = runtime.add_item.object(
    id: "carts",
    class_name: "Cart",
    host: "api",
    methods: [runtime.quantity.rpc()],
)
let _ = runtime.stock_check.worker(
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    bindings: [("CARTS", .DurableObject(carts))],
)
```

::

For an object that serves only RPC calls with no fetch handler, call `notation.cloudflare.rpc_object` with at least one method in `methods`. Use `notation.cloudflare.object_rpc<T>(binding, name, method, args)` when calling a method implemented in JavaScript.

## Host an external class

Use `notation.cloudflare.durable_object` for a Durable Object class exported from a JavaScript file or a [Workerd bundle](../../authoring/bundles.md):

```blood [infra/carts.blood]
let carts = notation.cloudflare.durable_object(
    id: "carts",
    class_name: "Cart",
)
let _ = notation.cloudflare.worker("carts-host", .File("external/carts.mjs"), .{
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    bindings: [("CARTS", .DurableObject(carts))],
})
```

The Worker that both binds `carts` and exports `Cart` by name becomes its host.

## Class renames

Rename a class without losing stored objects by keeping `id` unchanged and updating `class_name` in one deploy:

```blood [infra/cart.blood]
let carts = runtime.add_item.object(
    id: "carts",
    class_name: "ShoppingCart",
    host: "api",
)
```

Deploy emits the Cloudflare rename migration automatically. To reuse the previous class name for a different namespace ID, deploy the rename or removal first, then add the new namespace in a later deploy.

## Deletion protection

Namespaces are protected by default with `protect: true`. Plan and deploy refuse to remove a namespace, change its ID, or delete or replace its hosting Worker. To remove a namespace intentionally:

1. Deploy `protect: false` while the hosting Worker still declares the namespace:

```blood [infra/cart.blood]
let carts = runtime.add_item.object(
    id: "carts",
    class_name: "Cart",
    host: "api",
    protect: false,
)
```

2. Remove the namespace declaration and binding, then plan and deploy:

```sh [Terminal]
notation plan --live
notation deploy --live
```

`notation destroy --live` removes the entire stage without running per-namespace protection checks (see [`notation destroy`](../../cli/destroy.md)).

## Host transfers

Move a live namespace and all stored objects to another existing Worker across two steps:

1. Ensure the destination Worker is already deployed without the namespace.
2. Move `host` or the exported class to the destination Worker while keeping the `.DurableObject(carts)` binding on the previous host.

Deploy verifies the previous host in state and performs Cloudflare's transfer sequence before updating the old host. Transfer and rename in separate deploys, and do not rename or delete other namespaces on the target Worker during a transfer.

## Attached containers

Pass `container: .Some(notation.cloudflare.Container { ... })` on `ObjectOptions` or `DurableObjectOptions` to attach a Linux container to each object instance (see [Containers](./containers.md)).

## Reference

### `DurableObjectOptions`

Passed to `notation.cloudflare.durable_object(options)`:

| Option | Description |
| :--- | :--- |
| `id` | Stable namespace identifier preserved across renames and transfers |
| `class_name` | Exported Durable Object class name on the hosting Worker |
| `protect` | Blocks accidental removal or host deletion during deploy |
| `container` | Optional `notation.cloudflare.Container` configuration |

`protect` defaults to `true`. `id` accepts 1 to 64 letters, digits, underscores, or hyphens.

### `ObjectOptions`

Passed to `<fn>.object(options)` and `notation.cloudflare.rpc_object(options)`:

| Option | Description |
| :--- | :--- |
| `id` | Stable namespace identifier preserved across renames and transfers |
| `class_name` | Exported class name; cannot be `"default"` |
| `host` | ID of the hosting Worker |
| `methods` | Optional list of RPC `Method` handlers |
| `protect` | Blocks accidental removal or host deletion during deploy |
| `container` | Optional `notation.cloudflare.Container` configuration |

`protect` defaults to `true` and `methods` defaults to empty. `notation.cloudflare.rpc_object` requires at least one entry in `methods`. Tail handlers cannot be attached to a Durable Object; declare them on the hosting Worker instead.

### `notation.cloudflare.Storage` runtime functions

| Function | Description |
| :--- | :--- |
| `notation.cloudflare.object_name()` | Returns the instance name passed by the caller as `Option<str>` |
| `notation.cloudflare.storage_get<T>(key)` | Decodes a stored value as `Option<T>` |
| `notation.cloudflare.storage_put(key, value)` | Persists a JSON-serializable value |
| `notation.cloudflare.storage_delete(key)` | Removes a key and returns whether it existed |
| `notation.cloudflare.storage_list<T>(prefix)` | Lists stored entries matching `prefix` as `Map<str, T>` |
| `notation.cloudflare.sql<T>(query, args)` | Executes SQLite with `?` placeholders and decodes rows as `Vec<T>` |

`storage_get`, `storage_list`, and `sql` fail with `notation.cloudflare.BadStorage` when decoding fails. `notation.cloudflare.Storage` is available only to Durable Object fetch and RPC handlers, never directly to a Worker fetch handler.

### Hosting and transfer rules

- **Single host** – Exactly one Worker binds a namespace and exports its class by name.
- **No duplicate class names** – One Worker cannot host two namespaces sharing the same `class_name`.
- **No simultaneous rename and transfer** – Move the namespace first, then rename `class_name` in a later deploy.
- **SQLite-only source Worker** – Transfers abort if the previous host owns any legacy non-SQLite namespace in Cloudflare.
- **Retained previous host** – Keep the namespace bound on the old host during transfer; untracked source scripts matching the old host's name abort the deploy.
