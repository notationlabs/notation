# Durable Objects

Use a Durable Object when several calls need to update the same state. This example gives each user their own visit counter. The Worker receives requests and uses the user's name to choose an object.

## Define the class and its host

::code-group

```blood [runtime/visits.blood]
@derive(cloudflare.Object)
pub fn visit() -> u64 needs { cloudflare.Storage } fails { cloudflare.BadStorage } {
    let count = (cloudflare.storage_get<u64>("visits")? ?? 0) + 1
    cloudflare.storage_put("visits", count)
    count
}

@derive(cloudflare.Worker)
pub fn page(user: str) -> notation.Response needs { cloudflare.Env } fails { cloudflare.BadBinding } {
    cloudflare.object_fetch("VISITS", user, "https://visits.local/")?
}
```

```blood [infra/visits.blood]
let visits = visit.object(id: "visits", class_name: "Visits", host: "page")
let _ = page.worker(
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    bindings: [("VISITS", .DurableObject(visits))],
)
```

::

Here `visits` identifies the namespace in the deployment, `Visits` is the exported class and `page` is the ID of the hosting Worker. The binding name `VISITS` belongs to the Worker. The example uses a caller-supplied `user` for demonstration. For private counters, take the name from the authenticated identity.

Other Workers can bind the same namespace. The class has access to the host's bindings. `cloudflare.object_name()` returns the current object's name if it has one.

## Store values

`storage_get<T>(key)?` returns `.None` for a missing key. If an old value cannot decode as `T`, the call fails with `cloudflare.BadStorage`. Use `storage_put(key, value)` to store a JSON value, `storage_delete(key)` to remove it and `storage_list<T>(prefix)?` to read matching values.

For a SQLite query, define the type of a row and bind the values for `?` in order.

```blood [runtime/visits.blood]
@derive(std.Json)
pub struct Entry {
    pub page: str
    pub hits: u64
}

pub fn popular(minimum: u64) -> Vec<Entry>
    needs { cloudflare.Storage } fails { cloudflare.BadStorage } {
    cloudflare.sql<Entry>(
        "SELECT page, hits FROM visits WHERE hits >= ? ORDER BY hits DESC",
        [notation.value(minimum)],
    )?
}
```

This assumes a table called `visits`. Storage keys and SQL tables are separate. See [SQLite-backed Durable Object storage](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/).

## Call a method

Add a method to read the counter without incrementing it.

```blood [runtime/visits.blood]
@derive(cloudflare.Rpc)
pub fn seen() -> u64 needs { cloudflare.Storage } fails { cloudflare.BadStorage } {
    cloudflare.storage_get<u64>("visits")? ?? 0
}
```

Pass `methods: [seen.rpc()]` to `visit.object`. A Worker with the binding can now call `seen.call().send_to("VISITS", "alice")?`. An object that only serves [RPC](./workers.md#service-rpc) can use `cloudflare.rpc_object(id: "visits", class_name: "Visits", host: "page", methods: [seen.rpc()])`.

## Host an existing class

Use `cloudflare.durable_object(id: "carts", class_name: "Cart")` and bind it to the Worker that exports `Cart`. For a JavaScript or TypeScript module the CLI reads the exports with the [build tools](../../authoring/bundles.md). For a class that runs a Docker image, set [`container`](./containers.md).

## Rename, transfer or remove a namespace

Keep the namespace ID when renaming the class. To move a namespace, first deploy its destination Worker. Then move the export to that Worker and keep the binding on both Workers. Deploy checks the previous host in state before transferring any objects. Rename and transfer in separate deploys.

A namespace is protected by default. Deploy refuses to remove it or delete its host. First deploy `protect: false` while the class still exists, then remove the declaration in a later deploy.

**[Destroy](../../cli/destroy.md) removes even protected namespaces and their objects.**
