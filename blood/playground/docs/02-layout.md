# Layout

The shop has the same folders as a TypeScript app:

```text
main.blood              the app's name, stage and providers
infra/shop.blood        declares the infrastructure
runtime/checkout.blood  a Lambda function
runtime/ship.blood      a Lambda function
runtime/views.blood     two Workers
shared/schema.blood     types that both sides use
```

Code in `infra` runs on your machine when you plan or deploy. Code in `runtime` runs in the cloud.

The folders are for the reader. Blood checks the boundary from each function's `needs` row, so it doesn't depend on which file the code is in. See [Permissions](/docs/permissions).

## Names

Blood has no imports. The full name of a function says where it comes from:

| Name | Where it comes from |
|---|---|
| `aws.queue` | The AWS provider |
| `cloudflare.kv` | The Cloudflare provider |
| `runtime.checkout` | The shop's `runtime` folder |
| `runtime.views.record` | `runtime/views.blood` |

The `namespace` line at the top of a file sets the first part of the name. It isn't taken from the folder, so keep the two the same:

```blood
namespace shop.runtime
```

Files in `infra` and `shared` use `namespace shop`. So infra code can write `runtime.checkout` and `Order`, and a function writes `shop.Order`.

## Several functions in a file

Related functions can share a file and a namespace. This is `runtime/views.blood`:

```blood
namespace shop.runtime.views

/// Adds a visit to the page's count.
@derive(cloudflare.Worker)
pub fn record(
    counts: cloudflare.Kv<u64>,
    visit: shop.Visit,
) -> u64 needs { cloudflare.Kv.Read, cloudflare.Kv.Write } {
    let total = count(counts, visit) + 1
    counts.put(visit.page, total)
    total
}

/// Returns how many visits the page has had.
@derive(cloudflare.Worker)
pub fn count(
    counts: cloudflare.Kv<u64>,
    visit: shop.Visit,
) -> u64 needs { cloudflare.Kv.Read } {
    counts.get(visit.page) ?? 0
}
```

`record` and `count` are separate Workers. When `record` calls `count`, it is a normal function call inside the same Worker.

A function's ID includes the namespaces inside `runtime`, so functions in different files can have the same name. `runtime.views.count` has the ID `views-count`, and `runtime.checkout` has the ID `checkout`. If you move a function to another namespace, the next deploy replaces it.
