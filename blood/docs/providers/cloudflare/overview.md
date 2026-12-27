# Cloudflare

Start with the two Workers in [the shop](../../core/quickstart.md). One records a visit to a page. The other reads the count. They share a Workers KV namespace, so you can try both Workers and the binding together.

## Run both Workers locally

From the repository root, install the JavaScript dependencies with `pnpm install`. Put the native `notation` command from the quickstart and the [build tools](../../cli/compile.md) on your path. The shop includes Lambda functions, so this build needs Zig as well as `wasm-ld`.

```sh [Terminal]
cd blood/examples/shop
CLOUDFLARE_ACCOUNT_ID=local notation compile
node workers.mjs
```

The check sends requests to the compiled Workers through workerd. It needs no Cloudflare token. The shop also declares AWS resources, so a live deploy of the whole example would contact **both** providers.

## Declare just the Cloudflare resources

In a new Blood app, use the same [package and workspace](../../core/project-config.md) as the shop. Copy the shop's `ViewCounts` services, `Visit` and `runtime/views.blood`. Keep the `shop` namespace for this example. Give the app its own name so its deployments have separate [state](../../core/state.md).

```blood [main.blood]
namespace shop

pub fn main() needs { std.sys.Env, std.sys.Stdio } fails { cloudflare.NoAccount } {
    let app = notation.App { name: "visits", default_stage: "dev" }
    provide { cloudflare.Provider.Program, notation.Infra.Program(app) } {
        let options = cloudflare.WorkerOptions {
            compatibility_date: .{ year: 2026, month: 10, day: 12 },
        }
        runtime.views.record.worker(options)
        runtime.views.count.worker(options)
        ViewCounts.kv()
    }
}
```

`cloudflare.Provider.Program` supplies the account ID. An infrastructure function that uses both this provider and `notation.Infra` can write `needs { cloudflare.Infra }`.

## Credentials

Set `CLOUDFLARE_ACCOUNT_ID` in the shell where you run the CLI. For a local plan you can use `CLOUDFLARE_ACCOUNT_ID=local notation plan`.

For a live plan, deploy or destroy, use the real account ID and set `CLOUDFLARE_API_TOKEN` to an [API token](https://developers.cloudflare.com/fundamentals/api/get-started/create-token/) for that account. Grant only the permissions your resources need.

| Resource | Permission |
| --- | --- |
| [Workers](./workers.md), [Durable Objects](./durable-objects.md), [Workflows](./workflows.md) and [managed state](../../cli/state-deploy.md) | Workers Scripts Edit |
| [Workers KV](./kv.md) | Workers KV Storage Edit |
| [Queues](./queues.md) | Queues Edit |
| [R2](./r2.md) | Workers R2 Storage Edit |
| [R2 tags](./r2.md#local-uploads-and-tags) | Tag Write |
| [Basin Catalog](./r2.md#basin-catalog) | Workers R2 Data Catalog Write |
| [Worker routes](./workers.md#routes) | Workers Routes Edit on the zone |
| [Access policies](./access.md) | Access Policies Write |
| [DNS](./dns.md) | DNS Edit on the zone |

[Containers](./containers.md), [Vectorize](./vectorize.md), [Artifacts](./artifacts.md) and [Secrets](./secrets.md) list their own permissions. Confirm that the account has a workers.dev subdomain if you want public Worker URLs.

## Deploy

A live plan reads the account. Check the resources and stage before deploying.

```sh [Terminal]
notation plan --live
notation deploy --live
notation plan --live
```

An account resource records its account ID in state. DNS records and Worker routes use a zone ID. Changing a shell variable cannot move a deployment to another account.

To remove the two Workers and **all the counts** from this example, run `notation destroy --live` from the same app and stage.
