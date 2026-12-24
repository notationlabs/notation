# Layout

The shop has the same folders as a TypeScript app:

```text
main.blood              the app's name, stage and providers
infra/shop.blood        declares the infrastructure
infra/consume.blood     a building block for queues
runtime/checkout.blood  a Lambda function
runtime/ship.blood      a Lambda function
runtime/views.blood     two Workers
shared/schema.blood     types, such as Order
shared/services.blood   the queues and stores
shared/errors.blood     what can go wrong
```

Code in `infra` runs on your machine when you plan or deploy. Code in `runtime` runs in the cloud.

The folders are for the reader. Blood checks the boundary from each function's `needs` row, so it doesn't depend on which file the code is in. See [Permissions](/docs/permissions).

## Names

Blood has no imports. The full name of a function says where it comes from:

| Name | Where it comes from |
|---|---|
| `aws.api` | :aws: The AWS provider |
| `cloudflare.WorkerOptions` | :cloudflare: The Cloudflare provider |
| `shop.Orders` | The shop's `shared` folder |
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

`record` and `count` are separate Workers.

## IDs

The ID of a resource comes from its name:

| Name | ID |
|---|---|
| `shop.runtime.checkout` | `checkout` |
| `shop.runtime.views.count` | `views-count` |
| `shop.Orders` | `orders` |
| `shop.ViewCounts.Read` | `view-counts`, the store of `ViewCounts` |

So functions in different files can have the same name. If you rename a function or a service, or move it to another namespace, the next deploy replaces it. A replaced queue or store loses what is in it.
