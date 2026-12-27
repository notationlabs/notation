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

### A document in several parts

Use the same type in the infra code and the Worker.

```blood
@derive(std.Json)
pub struct Display {
    pub currency: str
    pub prices: Vec<u64>
}
```

The infra code can declare the document in one module and pass it to another to fill in the prices.

```blood
let page = settings.document<Display>(
    id: "product", key: "display",
    value: .Some(std.json.Value.parse(r#"{"currency":"GBP"}"#)?),
)
let prices: Map<str, Vec<u64>> = Map.new()
prices.insert("prices", [5, 10, 20])
page.contribute(prices)
```

The resource ID is `kv-json:product`, the same as for `kvJson({ id: "product", … })` in TypeScript. Contributions merge object keys. Two different values for a single key conflict, including two different arrays. Plan checks that the result decodes as `Display`. If a field needs an output that doesn't exist yet, deploy checks it before writing the key.

Bind the namespace with `("SETTINGS", .Kv(settings))`. A Worker that needs `cloudflare.Env` reads the document with `cloudflare.read_kv_json<Display>("SETTINGS", "display")?`. A missing key gives `.None`. A wrong type or invalid JSON gives `cloudflare.KvJsonError`.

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

### Hosting the class in Blood

Derive `cloudflare.Object` on the function that handles a request. Give its `.object` call the ID of the Blood Worker that will export the class.

```blood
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

In the infra code, bind the namespace on its host.

```blood
let visits = visit.object(id: "visits", class_name: "Visits", host: "page")
let _ = page.worker(
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    bindings: [("VISITS", .DurableObject(visits))],
)
```

The Worker and its classes share the same bindings. Each object has its own storage. `cloudflare.object_name()` gives the name of this object, here the value of `user`. `storage_list<T>(prefix)` lists matching keys and their values, and `storage_delete(key)` returns whether the key was there.

Use `cloudflare.sql<Row>(query, args)?` for the object's [SQLite database](https://developers.cloudflare.com/durable-objects/api/sqlite-storage-api/). It decodes each row as a `Row` with `@derive(std.Json)`. Pass values for the query's `?` placeholders in a `Vec<std.json.Value>`.

### Call a method

An object can also expose [RPC methods](/docs/functions). Each method sees the same storage as the object's fetch handler.

```blood
@derive(cloudflare.Rpc)
pub fn seen() -> u64 needs { cloudflare.Storage } fails { cloudflare.BadStorage } {
    cloudflare.storage_get<u64>("visits")? ?? 0
}
```

Add `methods: [seen.rpc()]` to `visit.object` above. To expose just the methods, use `cloudflare.rpc_object(id: "visits", class_name: "Visits", host: "page", methods: [seen.rpc()])`. A Worker with the binding calls `seen.call().send_to("VISITS", "alice")?`. If the method is defined in JavaScript, call it by name with `cloudflare.object_rpc<u64>("VISITS", "alice", "seen")?`.

### Containers

Set `container` on a namespace whose class runs an image.

```blood
let jobs = cloudflare.durable_object(
    id: "jobs", class_name: "Job",
    container: .Some(.{
        image: .{ context: "../job" },
        max_instances: 8,
        instance_type: .Some(.Standard2),
        constraints: .Some(.{ regions: [.WEUR, .EEUR], jurisdiction: .Some(.Eu) }),
    }),
)
```

Bind `jobs` on the Worker that exports `Job`. The class decides when to start the container and what to send it. The simulator doesn't run Docker.

For a Blood class, pass the same `container` option to `job.object(id: "jobs", class_name: "Job", host: "jobs-api", …)`. Its handler can start the container and forward a request to a port.

```blood
@derive(cloudflare.Object)
pub fn job(request: notation.Request) -> notation.Response
    needs { cloudflare.Storage }
    fails { cloudflare.container.Unavailable } {
    if !cloudflare.container.running()? {
        cloudflare.container.start()?
    }
    cloudflare.container.set_inactivity_timeout(60000)?
    cloudflare.container.fetch(8080, "http://job/run", request) catch {
        cloudflare.container.Unavailable { .. } => notation.Response { status: 503 },
    }
}
```

[`running()`](https://developers.cloudflare.com/containers/api/durable-object-container/) includes startup. If the process hasn't opened port 8080 yet, this handler returns 503. The timeout keeps the container around for a minute after the object becomes inactive. Use `inspect()` for the image and labels, `signal(15)` to request shutdown, `monitor()` to wait for exit and `destroy()` to stop it immediately.

The context and an optional `dockerfile` path are relative to the project root. By default, deploy uses the Dockerfile in the context. Keep a context with symlinks outside the Blood package. The compiler rejects symlinks inside a package.

Plan hashes paths, permissions, contents, link targets, the Dockerfile and `build_args`. It skips `.git` and includes files listed in `.dockerignore`. Keep secrets out of build arguments and `environment_variables`.

Deploy uses Docker to build for `linux/amd64`, pushes to the account's Cloudflare registry and pins the application to the registry digest. A read, including a drift check, needs Containers Edit permission to obtain pull credentials. Deleting an image resource leaves the image in the registry.

A new configuration rolls out to a quarter of the instances at a time. A change to `max_instances` or `constraints` alone updates the application in place. Changing the network mode requires replacement. The new application has to start its instances before they can serve requests.
