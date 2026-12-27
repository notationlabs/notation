# Bundle an existing handler

You can move infrastructure to Blood while keeping a TypeScript handler. Declare the bundle once and use it as the function's code. The build runs when the CLI prepares the graph.

## Bundle a Lambda

These files sit in the app directory.

::code-group

```ts [prices.ts]
export async function handler() {
  return { currency: "GBP", price: 3 };
}
```

```blood [infra/prices.blood]
let code = notation.bundle(
    id: "prices", entry: "prices.ts", platform: .Node,
)
let lookup = aws.lambda(id: "lookup", code: .Bundle(code))
api.get("/prices", lookup)
```

::

Here `api` is an [HTTP API](../providers/aws/api-gateway.md). The handler receives the AWS event. For a different named export, set `handler` on the Lambda. Two Lambdas can use different exports of the same bundle.

## Bundle a Worker

Choose `.Workerd` for Cloudflare. Export a module handler from the entry.

::code-group

```ts [service.ts]
export default {
  fetch() {
    return new Response("open");
  },
};
```

```blood [infra/service.blood]
let code = notation.bundle(
    id: "service", entry: "service.ts", platform: .Workerd,
)
let _ = cloudflare.worker("service", .Bundle(code),
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
)
```

::

Use [bindings](../providers/cloudflare/workers.md) for stage-specific values, especially secrets. Everything you put into a module can end up in the deployed code.

## Check the output

Install the project's `@notation/cli` and provider packages. Run `notation plan --live` twice with the same stage and inputs. Look for `bundle:prices` or `bundle:service`. Edit an imported module and repeat. A change to the built bytes updates the consuming functions.

For code that is already ready to deploy, use `.File` or, on Lambda, `.Zip`. For generated JavaScript modules see the [bundles SDK](../reference/bundles-sdk.md). A function written in Blood uses the [native compiler](./compiler.md).
