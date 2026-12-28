# Workflows

A Cloudflare workflow runs a multi-step job and saves the result of each completed step so later retries or long waits resume from the last finished step. Each workflow points at a `WorkflowEntrypoint` class exported by a Worker. Notation Deploy registers the workflow alongside its Worker and manages its schedules, limits, retention, and event triggers.

Deploying workflows or triggers requires `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` with `Workers Scripts: Edit` (see [Cloudflare Overview](./overview.md)).

## Declare a workflow and schedule

Write a Worker module exporting a `WorkflowEntrypoint` subclass, declare the Worker with `notation.cloudflare.worker`, and call `.workflow(...)` on its handle. This example runs a weekly report every Monday at 09:00 UTC:

::code-group

```js [external/reports.mjs]
import { WorkflowEntrypoint } from "cloudflare:workers";

export class OrderReport extends WorkflowEntrypoint {
  async run(event, step) {
    const orders = await step.do("load orders", async () => {
      const response = await fetch("https://api.example.com/orders");
      return response.json();
    });
    return step.do("count orders", async () => ({
      instance: event.instanceId,
      total: orders.length,
    }));
  }
}

export default {
  fetch: () => new Response("Not found", { status: 404 }),
};
```

```blood [infra/reports.blood]
namespace orders

pub fn infra() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let worker = notation.cloudflare.worker("reports", .File("external/reports.mjs"), .{
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        url: false,
    })
    let report = worker.workflow(
        id: "workflow:order-report",
        name: "$prefix--order-report",
        class_name: "OrderReport",
        schedules: ["0 9 * * MON"],
        steps: .Some(500),
        concurrency: .Some(10),
        success_retention: .Some(.Duration("12 hours")),
        error_retention: .Some(.Milliseconds(60_000)),
        jurisdiction: .Some(.Eu),
    )
    // Pass `report` to `worker.triggers(...)` below to invoke it on events.
}
```

::

You can also compile a TypeScript workflow class with `notation.bundle` using `platform: .Workerd` and pass `.Bundle(bundle)` to `notation.cloudflare.worker` (see [Bundles](../../authoring/bundles.md)).

- Include the app and stage in `name` so stages sharing an account do not collide; deploy fails if another workflow already uses the name.
- Check the spelling of `class_name`. Cloudflare accepts a class name the module does not export, causing every instance to fail at start time.
- Keep `url: false` if the Worker only runs workflows and needs no public endpoint.

## Start an instance

Cloudflare starts instances automatically according to `schedules`. You can also trigger an instance manually with Wrangler or the Cloudflare REST API:

```sh [Terminal]
npx wrangler workflows trigger orders-app--dev--order-report
```

Wait about a minute after the first deploy of a new Worker before triggering an instance manually. An instance started before Cloudflare propagates the script fails with `Worker not found`.

## Start an instance on an event

Call `worker.triggers(id, triggers)` to start workflows in response to account events. This example triggers `report` when someone pushes to the `api` repository in the `shop` [Artifacts](./artifacts.md) namespace:

```blood [infra/reports.blood]
worker.triggers("reports:triggers", [.{
    event: "cf.artifacts.repo.pushed",
    filter: [
        ("namespace", .Text("shop")),
        ("repo_name", .Text("api")),
    ],
    targets: [.Workflow(report)],
}])
```

`.Workflow(report)` reads both `ScriptName` and `WorkflowName` from the output of `worker.workflow(...)`, so Deploy creates the workflow before registering the trigger. Targets may belong to another Worker. To target a workflow outside this deployment, use `.Named { script_name: "reports", workflow_name: "daily" }`.

Always include `filter` when supported by the event type. An unfiltered trigger starts a billable instance for every matching event in the account.

Declare all triggers owned by a Worker in a single `worker.triggers(...)` call because each update replaces the full list in Cloudflare. The first deploy refuses to overwrite unmanaged triggers already present on the Worker. To change the trigger resource ID, remove the triggers in one deploy and re-add them under the new ID in the next deploy.

## Limits and retention

Omitting `steps`, `concurrency`, `success_retention`, or `error_retention` resets that setting to your Cloudflare account and plan defaults on the next deploy.

On Workers Paid, scheduled instances do not count toward `concurrency` during their first hour, so scheduled runs can overlap even when `concurrency` is `1`. Workers Free accounts enforce lower maximums such as 1,024 steps; when a setting exceeds your plan limit, Cloudflare refuses the update without naming the rejected field.

Write retention durations with `.Milliseconds(n)` or `.Duration("12 hours")`. Only lower-case units from `second` to `month` are accepted.

## Deploy a new version and replace workflows

`worker.workflow(...)` links to both `worker.script_name()` and `worker.version_id()`. Whenever a deploy uploads a new Worker version, Deploy updates the workflow after the new version starts serving traffic. Running instances finish on the version they started with.

Changing `name` or `jurisdiction` cannot happen in place. Deploy must delete the workflow along with all running and finished instances, so loss protection blocks the change by default. To preserve running instances, keep the old workflow unchanged, declare a second workflow with a new ID and name, and remove `schedules` from the old workflow until its instances finish.

When you intentionally want to replace a workflow and discard its instances, preview the replacement first:

```sh [Terminal]
notation plan --live --replace cloudflare:workflow:order-report --override-loss-protection cloudflare:workflow:order-report
```

Replacing a target workflow deletes its triggers temporarily until Deploy re-registers them afterward; events arriving during that gap do not start instances. If a target workflow was deleted outside Deploy, recreate it and replace the triggers resource with `--replace reports:triggers` to attach them again.

## Reference

### `WorkflowOptions`

Passed to `worker.workflow(options)`:

| Option | Description |
| :--- | :--- |
| `id` | Unique workflow resource ID within the deployment |
| `name` | Account-unique immutable workflow name |
| `class_name` | Name of the exported `WorkflowEntrypoint` class |
| `jurisdiction` | Optional immutable region: `.Eu`, `.Us`, or `.Fedramp` |
| `schedules` | Optional list of distinct five-field UTC cron expressions |
| `steps` | Optional maximum steps per instance, from `1` to `25_000` |
| `concurrency` | Optional maximum concurrent instances, from `1` to `50_000` |
| `success_retention` | Optional retention for successful instances |
| `error_retention` | Optional retention for failed instances |

`name` accepts 1 to 64 letters, digits, underscores, or hyphens with no leading hyphen and is case-sensitive. `class_name` accepts 1 to 255 characters. `schedules` accepts up to 100 expressions, each up to 256 characters; use day names like `MON` because Cloudflare numbers Sunday as `1` rather than `0`.

`Retention` accepts `.Milliseconds(n)` from `1` to `2_592_000_000` or `.Duration(text)` using `second`, `seconds`, `minute`, `minutes`, `hour`, `hours`, `day`, `days`, `week`, `weeks`, `month`, or `months` up to 30 days.

### `WorkflowTrigger`, `TriggerTarget`, and `FilterValue`

Passed to `worker.triggers(id, triggers)`:

| Type | Description |
| :--- | :--- |
| `WorkflowTrigger` | Struct with `event`, optional `filter`, and `targets` |
| `TriggerTarget` | `.Workflow(output)` or `.Named { script_name, workflow_name }` |
| `FilterValue` | `.Text(str)`, `.Number(f64)`, or `.Bool(bool)` |

Each Worker accepts 1 to 100 triggers, and each trigger accepts 1 to 100 targets. Cloudflare enforces an undocumented limit of 5 triggers per event type on a single Worker. `.Text` values allow up to 1,024 UTF-16 code units, `.Number` requires a finite value, and `.Named` names accept 1 to 255 UTF-16 code units.

### Supported Artifacts event types

For [Artifacts](./artifacts.md) repositories, use filter keys `namespace` and `repo_name` with string values:

- `cf.artifacts.repo.created`, `cf.artifacts.repo.deleted`, `cf.artifacts.repo.forked`, and `cf.artifacts.repo.imported`
- `cf.artifacts.repo.pushed`, `cf.artifacts.repo.cloned`, and `cf.artifacts.repo.fetched`
- `cf.artifacts.repo.token.created` and `cf.artifacts.repo.token.revoked`

### Drift detection

Live plans detect deleted workflows and external edits to `script_name`, `class_name`, and `schedules` (ignoring schedule order). Jurisdiction, step limits, concurrency, and retention are not compared against Cloudflare during `plan`. For triggers, live plans detect deletions and changes to the event, filter, and target set regardless of order.
