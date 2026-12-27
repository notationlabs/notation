# Workers KV

Use a service when a Worker owns the values. Declare individual keys when deploy owns the values. Keeping separate keys for each prevents the next deploy from overwriting a Worker's changes.

## Share a namespace between Workers

The shop gives one handler read and write access. The other can only read.

::code-group

```blood [shared/services.blood]
@derive(cloudflare.Kv)
@cloudflare.Kv(id: "view-counts")
pub service ViewCounts {
    fn get(page: str) -> Option<u64>
    fn put(page: str, count: u64)
}

@derive(cloudflare.Kv)
@cloudflare.Kv(id: "view-counts")
pub service ViewCounts.Read {
    fn get(page: str) -> Option<u64>
}
```

```blood [runtime/views.blood]
namespace shop.runtime.views

/// Adds a visit to the page's count.
@derive(cloudflare.Worker)
pub fn record(visit: shop.Visit) -> u64 needs { shop.ViewCounts } {
    let total = (shop.ViewCounts.get(visit.page) ?? 0) + 1
    shop.ViewCounts.put(visit.page, total)
    total
}

/// Returns how many visits the page has had.
@derive(cloudflare.Worker)
pub fn count(page: str) -> u64 needs { shop.ViewCounts.Read } {
    shop.ViewCounts.Read.get(page) ?? 0
}
```

::

Call `ViewCounts.kv()` once in the same app as the Workers. Notation uses the ID in `@cloudflare.Kv` to declare one namespace and bind it on each Worker that needs the service. Here the ID is `view-counts` and the binding is `view_counts`.

The service writes JSON. A missing key gives `.None`. Keep the same value type in both services. Blood can reject a call to `put` on `ViewCounts.Read`, but it cannot check the stored data in advance.

The count is approximate. Two visits can overwrite each other, and [KV reads can lag behind writes](https://developers.cloudflare.com/kv/api/read-key-value-pairs/). For a count that must serialize updates, use a [Durable Object](./durable-objects.md).

## Manage settings with deploy

```blood [infra/settings.blood]
let settings = cloudflare.kv_namespace(id: "settings", title: "shop--dev--settings")
settings.value("currency", "display/currency", "GBP")
settings.json_value<Vec<u64>>("prices", "display/prices", [5, 10, 20])
```

The first argument to each method is the resource ID. The second is the key inside the namespace. Bind `("SETTINGS", .Kv(settings))` on a Worker. A handler with `cloudflare.Env` can read `cloudflare.kv_get("SETTINGS", "display/currency")?` or `cloudflare.read_kv_json<Vec<u64>>("SETTINGS", "display/prices")?`. The JSON reader fails with `cloudflare.KvJsonError` if a present value cannot decode.

## Assemble a JSON document

A document collects contributions to one key. Here the shop supplies the currency and its pricing module can supply the prices later.

::code-group

```blood [shared/display.blood]
@derive(std.Json)
pub struct Display {
    pub currency: str
    pub prices: Vec<u64>
}
```

```blood [infra/settings.blood]
let currency: Map<str, str> = Map.new()
currency.insert("currency", "GBP")
let page = settings.document<Display>(
    id: "product", key: "display",
    value: .Some(notation.value(currency)),
)
let prices: Map<str, Vec<u64>> = Map.new()
prices.insert("prices", [5, 10, 20])
page.contribute(prices)
```

::

This declares `kv-json:product`, the same resource as TypeScript's `kvJson({ id: "product", … })`. [Contributions](../../core/outputs-and-contributions.md) merge object fields. Two different arrays for `prices` conflict. Plan checks the assembled `Display` when it has every value. Deploy checks it before writing if any outputs were unknown at plan time.

## Change a namespace

Give each namespace a distinct title in the account. Set `jurisdiction` at creation if needed. Its options are `.Some(.Eu)`, `.Some(.Us)` and `.Some(.Fedramp)`. A title change can keep the namespace. A jurisdiction change needs a different namespace.

Deleting a namespace removes every key, including values written by Workers. Check the [plan](../../cli/plan.md) for replacements before deploying.
