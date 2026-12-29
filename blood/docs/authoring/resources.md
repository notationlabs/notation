# Resources

Notation Deploy manages cloud resources outside its built-in AWS and Cloudflare packages through installed TypeScript provider classes. In Blood, declare those classes with `notation.ResourceType` for stateful apps or `notation.StatelessType` for stateless apps, and wrap the declarations in Blood functions that enforce local checks and return typed references.

Install the provider package and a matching `@notation/cli` in your project directory so Deploy can load the class during planning, deployment, and cleanup.

## Declare a provider resource

Pair two strings from the provider's [TypeScript resource definition](../../../docs/authoring/resources.md): `provider` names the importable package export, and `kind` names the resource's full type.

::code-group

```ts [src/webhook-endpoint.ts]
import * as v from "valibot";
import { defineResource, mergeContributions, ResourceNotFoundError } from "@notation/resource";

export const WebhookEndpoint = defineResource({
  type: "acme/webhooks/WebhookEndpoint",
  provider: "@acme/webhooks/resources",
  deletes: "delivery history",
})
  .defineSchema({
    accountId: { propertyType: "param", presence: "required", immutable: true, secondaryKey: true, value: v.string() },
    endpointId: { propertyType: "computed", presence: "required", primaryKey: true, value: v.string() },
    url: { propertyType: "param", presence: "required", value: v.string() },
    headers: { propertyType: "param", presence: "optional", value: v.record(v.string(), v.string()), collect: mergeContributions },
    signingSecret: { propertyType: "credential", value: v.string() },
  } as const)
  .defineOperations({
    create: async (params) => webhookClient.createEndpoint(params),
    read: async (key) => {
      const ep = await webhookClient.getEndpoint(key.accountId, key.endpointId);
      if (!ep) throw new ResourceNotFoundError("Webhook endpoint was not found");
      return ep;
    },
    update: async (key, _patch, params) => { await webhookClient.updateEndpoint(key.accountId, key.endpointId, params); },
    delete: async (key) => { await webhookClient.deleteEndpoint(key.accountId, key.endpointId); },
  });
```

```blood [infra/webhooks.blood]
@derive(std.Json)
pub struct WebhookConfig {
    @std.Json(rename: "accountId")
    pub account_id: str
    pub url: str
}

pub fn orders_webhook(url: str) -> notation.ResourceRef needs { notation.Infra } {
    if !url.starts_with("https://") {
        notation.Infra.refuse("Webhook endpoint URL must use https://")
    }
    let endpoints = notation.ResourceType {
        provider: "@acme/webhooks/resources",
  deletes: "delivery history",
        kind: "acme/webhooks/WebhookEndpoint",
    }
    endpoints.declare("orders-webhook", WebhookConfig {
        account_id: "acct_orders",
        url,
    })
}
```

::

Set `deletes` on the TypeScript class to the name of the data that a delete loses. Use `false` if the next deploy can restore everything from code. Here, the next deploy can recreate the webhook but cannot recover its delivery history.

- **Use an importable `provider` specifier** – Deploy imports the provider class during orphan cleanup after the declaration leaves your Blood code, so never use a relative path.
- **Encode config as a JSON object** – Pass a struct deriving `std.Json` or a map. Use `@std.Json(rename: "...")` or `@std.Json(rename_all: "camelCase")` when the TypeScript schema expects different key casing.
- **Fail early with `notation.Infra.refuse`** – Local validation stops the plan before invoking the provider process.
- **Keep resource IDs stable** – Changing `"orders-webhook"` to another ID registers a new resource and schedules the old instance for deletion.

## Wire outputs and dependencies

A resource reference carries lazy handles for outputs, prior state outputs, credentials, and contributions without calling the remote API.

| Member | Result |
| :--- | :--- |
| `id` | Logical resource ID |
| `output(field)` | Lazy `notation.Output` resolved after apply |
| `state_output(field)` | Stable `notation.StateOutput` from deployment start |
| `credential(field)` | Opaque `notation.Credential` handle |
| `contribute(field, part)` | JSON part added to a collected field |

Pass outputs directly into downstream declarations so Deploy builds the dependency graph automatically. When a provider class defines named dependencies for derived parameters or needs explicit ordering without a ref, pass `notation.ResourceOptions`.

| Field | Purpose |
| :--- | :--- |
| `dependencies` | Map of provider dependency names to resource IDs |
| `depends_on` | Extra resource IDs that must precede this resource |
| `group` | Optional `notation.Group` for plan grouping |

The `dependencies` map defaults to empty, `depends_on` defaults to empty, and `group` defaults to `.None`.

Pass the webhook URL and credential handle straight into an AWS Lambda consumer.

```blood [infra/orders.blood]
let endpoint = orders_webhook("https://orders.example.com/webhooks")
let _ = notation.aws.lambda(
    id: "dispatch",
    code: .File("dispatch.mjs"),
    env: [
        ("WEBHOOK_URL", .Output(endpoint.output("url"))),
        ("WEBHOOK_SECRET", .Secret(endpoint.credential("signingSecret"))),
    ],
)
```

Use `endpoint.state_output("endpointId")` only inside a contribution to break a dependency cycle with an immutable value from the start of the deployment. Deploy refuses `state_output` references placed in ordinary config parameters.

## Contribute to collected fields

Call `contribute(field, part)` once per input to add data to a field that the provider class aggregates with its `collect` function.

```blood [infra/orders-headers.blood]
let headers: Map<str, std.json.Value> = Map.new()
headers.insert("x-service", notation.value("orders"))
headers.insert("x-endpoint", notation.value(notation.Joined {
    parts: [notation.value("id:"), notation.value(endpoint.output("endpointId"))],
}))
endpoint.contribute("headers", headers)
```

Deploy stores each contributed part separately from the base config value, sorts parts deterministically by canonical content, and delivers the combined list to the provider class. On external provider resources, every contributed field routes through the provider's collector. On built-in AWS and Cloudflare resources, only schema-marked fields accept contributions – `Bindings`, `TailConsumers`, and `DurableObjectTransferSources` on Workers, `Value` on KV JSON entries, `Environment` on Lambda functions, and `PolicyDocument` on Lambda role policies.

Deploy also refuses any contribution that nests a `notation.Credential` or `notation.StateOutput` inside a `notation.Joined` or `notation.Derived` mapping; pass credential and state references whole.

## Lifecycle and engine bridge

When a Blood app declares external resources – or when state holds orphan records referencing a removed provider package – Deploy starts the installed TypeScript CLI in provider bridge mode (`graph --blood-manifest --providers plan` or `apply`).

```mermaid [Blood to TypeScript provider bridge]
flowchart TD
    A["Blood infra program"] --> B["Manifest JSON"]
    B --> C["Deploy engine"]
    C -->|"Built-in AWS / Cloudflare"| D["Native provider clients"]
    C -->|"External provider records"| E["Installed @notation/cli bridge"]
    E --> F["TypeScript resource class"]
```

During preparation, Deploy registers every external record that is not a credential source and retrieves its `notation.Kind` metadata – keys, immutable params, hidden fields, updatable fields, generated name rules, defaults, and loss-protection flags. During plan, deploy, and destroy, Deploy invokes `create`, `find`, `read`, `update`, and `delete` over the bridge and maps provider errors to `notation.Fault`.

| Variant | Meaning |
| :--- | :--- |
| `.NotFound` | Remote resource is absent |
| `.Exists` | Create collided with an existing remote resource |
| `.Unknown` | Outcome is uncertain after timeout or lost process |
| `.Refused` | Provider rejected the call without mutating state |

If the provider process exits during `create`, Deploy records `.Unknown` so the next deployment reconciles with `find` instead of creating a duplicate. Keep the provider package installed in the project until a final deploy or destroy deletes every recorded orphan instance.

## Check values and verify plans

Native wrapper helpers can register post-resolution parameter checks with `notation.Infra.check(id, param, validate)`. Deploy re-runs the Blood infra program with resolved values during planning so the callback can report a problem string before apply.

Run a [live plan](../cli/plan.md) in a development stage whenever you add or change an external resource declaration:

```sh [Terminal]
notation plan --live
```

External classes require `--live`. In the `plan.resource` events, check that `aws:lambda:dispatch` lists `@acme/webhooks:webhook-endpoint:orders-webhook` in `dependsOn`. See the [Resource SDK](../reference/resource-sdk.md) for `notation.Infra` helper operations including `declared`, `app`, `stage`, and `offer`.

## Use a stateless driver

In a [stateless app](../reference/project-config.md#stateless-mode) with `stateless: true`, declare installed stateless drivers using `notation.StatelessType`. Supply `driver` to identify the exported driver path inside the provider module, and pass `identity` when the driver manages a named remote target.

```blood [infra/publish.blood]
pub fn publish_webhook(url: str) -> notation.Output needs { notation.Infra } {
    let webhooks = notation.StatelessType {
        provider: "@acme/webhooks/stateless",
        kind: "acme/webhooks/WebhookEndpoint",
        driver: "sites.WebhookEndpoint",
    }
    let endpoint = webhooks.declare(
        "orders-webhook",
        WebhookConfig { account_id: "acct_orders", url },
        identity: .Some(notation.Identity { name: "orders-hook", owner: "orders" }),
    )
    endpoint.output("url")
}
```

`notation.StatelessOptions` accepts `dependencies` and `identity`. The returned `notation.StatelessRef` exposes `id`, `output(field)`, and `credential(field)`.

Follow these rules when using stateless drivers:

- **Match app mode to declaration type** – A `stateless: true` app refuses external resources declared with `notation.ResourceType`, and a stateful app refuses `driver`, `identity`, and secret writers.
- **Omit shared state** – Deploy refuses any `stateless: true` app that configures `state` on `notation.App`.
- **Expect no prior state** – For installed drivers, deploy executes `graph --blood-stateless` (`prepare` followed by `apply` in dependency order). The driver reads live remote state on every run, and there are no stored records for [state references](../reference/references.md).
- **Name stateless Workers explicitly** – Stateless Cloudflare Workers require `identity` with `name` and `owner`, and may attach `service` and `expect` to abort if another deployer published between inspection and apply.
