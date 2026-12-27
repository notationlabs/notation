# Workflows

A Cloudflare workflow runs a job in steps. Cloudflare saves completed step results so a later attempt can continue the job. Notation deploys a Worker and registers one of its exported classes as the workflow. The account token needs **Workers Scripts Edit**.

## Export the workflow class

The Worker module supplies the runtime entry point. This example uses a JavaScript class and a Blood declaration. A [Workerd bundle](../../authoring/bundles.md) can also export the class.

```js [handler.mjs]
import { WorkflowEntrypoint } from "cloudflare:workers";

export class Report extends WorkflowEntrypoint {
  async run(event, step) {
    return step.do("make report", async () => ({
      instance: event.instanceId,
      orders: 42,
    }));
  }
}

export default {
  fetch: () => new Response("Not found", { status: 404 }),
};
```

## Register a schedule

Declare the module with [`cloudflare.worker`](./workers.md) and call `workflow` on its handle. This report runs every Monday at 09:00 UTC.

```blood [infra/reports.blood]
let worker = cloudflare.worker("shop", .File("handler.mjs"), .{
    compatibility_date: .{ year: 2026, month: 10, day: 12 },
    url: false,
})
let report = worker.workflow(
    id: "workflow:report",
    name: "shop--dev--report",
    class_name: "Report",
    schedules: ["0 9 * * MON"],
    steps: .Some(500),
    concurrency: .Some(10),
    success_retention: .Some(.Duration("12 hours")),
    error_retention: .Some(.Milliseconds(60000)),
    jurisdiction: .Some(.Eu),
)
```

Match `class_name` to the class exported by the Worker. A spelling mistake can leave a registered workflow whose instances fail to start. The Worker can have its public URL disabled.

After deploying, you can also trigger one instance by name.

```sh [Terminal]
npx wrangler workflows trigger shop--dev--report
```

## Start an instance on an event

Start the same report when someone pushes to the `api` repository in the `shop` [Artifacts](./artifacts.md) namespace.

```blood [infra/reports.blood]
worker.triggers("shop:triggers", [.{
    event: "cf.artifacts.repo.pushed",
    filter: [("namespace", .Text("shop")), ("repo_name", .Text("api"))],
    targets: [.Workflow(report)],
}])
```

`.Workflow(report)` takes both names from the workflow's outputs, so deploy creates the workflow first. The target can belong to another Worker. For an existing workflow outside this app, use `.Named { script_name: "reports", workflow_name: "daily" }`.

The event determines the filter keys. Use `.Text` for up to 1,024 characters, `.Number` for a finite number or `.Bool` for a boolean. Without a filter, unrelated events of the same type can start billable instances.

Declare all 1 to 100 triggers of a Worker together. Each can have 1 to 100 targets. Cloudflare has refused more than five triggers of one type in tests. The first deploy refuses to overwrite existing triggers. Later updates replace the full list. To change the resource ID, remove the triggers in one deploy and add them back in the next.

Replacing a target workflow removes its triggers until deploy registers them again. Events during this gap cannot start instances. If somebody deleted the target outside Notation, deploy recreates it. Use [`--replace shop:triggers`](../../cli/deploy.md) to register the triggers again.

## Limits and retention

| Option | Meaning |
| --- | --- |
| `name` | Unique in the account, 1 to 64 letters, digits, underscores or hyphens, without a leading hyphen |
| `schedules` | Distinct five-field UTC cron expressions, up to 100 in the account |
| `steps` | Maximum steps per instance, from 1 to 25,000 |
| `concurrency` | Maximum concurrent instances, from 1 to 50,000 |
| `success_retention` and `error_retention` | How long to keep finished instances of each outcome, from 1 millisecond to 30 days |
| `jurisdiction` | Optional `.Eu`, `.Us` or `.Fedramp` |

`.Duration` takes a number and a unit from seconds to months, such as `"1 day"`. `.Milliseconds` takes an integer. The Cloudflare account plan can impose lower limits.

## Deploy a new version

The declaration refers to both `worker.script_name()` and `worker.version_id()`. A code change updates the workflow after the new Worker version is serving traffic. The provider sends the new settings together, including schedules and limits. It ignores Cloudflare's reordering of unchanged schedules.

Changing the name or jurisdiction replaces the workflow and deletes its instances, including running ones. To keep those instances, give a second workflow a separate ID and name. For a deliberate replacement, review [loss protection](../../cli/plan.md) first.
