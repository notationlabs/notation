# Workflows

A Cloudflare workflow runs a function in steps. Cloudflare saves the result of each step, so a run that fails or waits for days continues from its last finished step. The function is the `run` method of a class that a Worker exports, and each run of it is called an instance. Notation connects a workflow to its Worker, and sets its schedules, limits and event triggers.

Deploying a workflow or its triggers requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Workers Scripts: Edit** permission (see [Cloudflare Overview](./overview.md)).

## Declare a workflow

First write the Worker. It exports a class that extends `WorkflowEntrypoint`:

```ts [worker/orders.ts]
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from "cloudflare:workers";

export class OrderReport extends WorkflowEntrypoint {
  async run(event: WorkflowEvent<unknown>, step: WorkflowStep) {
    const orders = await step.do("load orders", async () => {
      const response = await fetch("https://api.example.com/orders");
      return (await response.json()) as { total: number }[];
    });
    return step.do("add totals", async () => orders.reduce((sum, order) => sum + order.total, 0));
  }
}

export default {
  fetch: () => new Response("Not found", { status: 404 }),
};
```

Then declare the Worker with `workers.WorkerScript`, and the workflow with `workflows.Workflow`. The example bundles the Worker's code with `@notation/build`, so install that package if your project doesn't have it. This workflow starts an instance each Monday at 09:00 UTC:

```ts [infra/orders.ts]
import { bundle } from "@notation/build/resources";
import { deployment } from "@notation/core";
import { workers, workflows } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

const code = bundle({
  id: "orders",
  platform: "workerd",
  entry: "worker/orders.ts",
});

const script = new workers.WorkerScript("worker:orders", {
  config: { CompatibilityDate: "2026-10-12" },
  dependencies: { code },
});

export const orderReport = new workflows.Workflow("workflow:order-report", {
  config: {
    WorkflowName: `${app}--${stage}--order-report`,
    ClassName: "OrderReport", // ← the name of the exported class
    Schedules: [{ cron: "0 9 * * MON" }],
  },
  dependencies: { script },
});
```

- Put the app and stage in `WorkflowName`, because deploy fails when the account already has a workflow with the name.
- Check the spelling of `ClassName`. Cloudflare accepts a class that the Worker doesn't export, and each instance then fails.
- `dependencies.script` takes a `WorkerScript`. It can't take a Worker that `$worker` or `worker()` declares, and `$worker` can't bind a workflow yet.

## Start an instance

Cloudflare starts an instance at each time that `Schedules` gives. You can also start one through [Cloudflare's REST API](https://developers.cloudflare.com/api/resources/workflows/), or with Wrangler:

```sh [Terminal]
npx wrangler workflows trigger shop--prod--order-report
```

Wait about a minute after the first deploy of the Worker. An instance that starts before Cloudflare can find the new Worker fails with `Worker not found.`

## Start an instance on an event

A trigger names a type of event in your Cloudflare account and the workflows to start when it happens. This example adds a trigger to the project from [Declare a workflow](#declare-a-workflow). The trigger is for pushes to the `api` repository in the `shop` namespace of [Artifacts](./artifacts.md):

```ts [infra/orders.ts]
new workflows.WorkflowsScriptTriggers("triggers:orders", {
  config: {
    Triggers: [
      {
        Type: "cf.artifacts.repo.pushed",
        Filter: { namespace: "shop", repo_name: "api" },
        Targets: [
          {
            ScriptName: orderReport.outputRef("ScriptName"),
            WorkflowName: orderReport.outputRef("WorkflowName"),
          },
        ],
      },
    ],
  },
  dependencies: { script },
});
```

- Put all triggers of a Worker in one `WorkflowsScriptTriggers`. Cloudflare stores them as one list, and an update replaces the list.
- Set `Filter`. A trigger without one isn't limited to a namespace or a repository, and Cloudflare bills for each instance that starts.
- Take the names of a target from its `Workflow`, as in the example, so that deploy creates the workflow before the trigger.

Deploy fails when the Worker already has triggers that Notation didn't set. It also fails when you change the ID of the `WorkflowsScriptTriggers`. In that case, deploy without the resource first, then add it with the new ID and deploy again.

When Cloudflare refuses a trigger, deploy fails and the previous triggers stay as they were.

## Limits and retention

These parameters limit the instances of a workflow, and set how long Cloudflare keeps the ones that ended:

```ts [infra/orders.ts]
config: {
  WorkflowName: `${app}--${stage}--order-report`,
  ClassName: "OrderReport",
  Schedules: [{ cron: "0 9 * * MON" }],
  Limits: { steps: 500 },
  Concurrency: { limit: 10 },
  DefaultRetention: {
    success_retention: "12 hours",
    error_retention: "2 weeks",
  },
},
```

When you remove `Limits`, `Concurrency` or `DefaultRetention` from your code, the next deploy resets it to the default of your Cloudflare account and plan.

On Workers Paid, an instance that a schedule starts doesn't count towards `Concurrency` for its first hour. So scheduled instances can overlap, even with `{ limit: 1 }`.

A retention is a number of milliseconds, or a number and a unit from `second` to `month`, in lower case. Notation refuses any other unit. Cloudflare would accept `"10 h"` and keep the instance for 10 milliseconds.

## Change a workflow

A workflow runs the version of the Worker that it was last deployed with. Whenever a deploy uploads a new version of the Worker, Notation therefore updates the workflow in the same deploy. Instances that already started finish on the old version.

A change of the `WorkerScript`'s ID is different. Deploy then moves the workflow to a new Worker and deletes the old one, so don't rely on running instances to finish.

Notation also updates the workflow in place when any parameter changes except `WorkflowName` and `Jurisdiction`. Cloudflare can't change those two. To apply such a change, Notation has to delete the workflow with its instances, even the running ones, and create it again. `notation plan` and `notation deploy` therefore fail. To keep the instances, change the old workflow back, and declare a second workflow with a new ID and name. Remove `Schedules` from the old workflow, so that only the new one starts instances. When the old instances have ended, remove the old workflow from your code.

If you don't need the instances, replace the workflow. Plan the replace first:

```sh [Terminal]
@pm.run("notation", "plan --replace workflow:order-report --override-loss-protection workflow:order-report")
```

The plan ends with the [`notation deploy`](../../cli/deploy.md) command that replaces the workflow.

This protection covers only a replace. When you remove a workflow from your code, the next deploy deletes it with its instances. `notation destroy` does the same.

A change to `CLOUDFLARE_ACCOUNT_ID` always fails. Set it back, or deploy to another stage.

## Reference

### `Workflow`

`workflows.Workflow` (`cloudflare/workflows/Workflow`) requires `dependencies: { script }`. It takes `ScriptName` and `ScriptVersionId` from the Worker, and `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. It accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `WorkflowName` | Required immutable name, unique in the account. 1 to 64 letters, digits, `_` and `-`. It can't start with `-`. Upper and lower case are different names |
| `ClassName` | Required name of the class that the Worker's main module exports |
| `Jurisdiction` | Optional immutable region that instances run in and store their state in: `"eu"`, `"us"` or `"fedramp"` |
| `Schedules` | Optional list of `{ cron }`, each a different cron expression in UTC with five fields. An account can have 100 |
| `Limits` | Optional `{ steps }`, the most steps that an instance can run, from 1 to 25,000. Sleeps don't count |
| `Concurrency` | Optional `{ limit }`, the most instances that can run at once, from 1 to 50,000. Waiting and paused instances don't count, and scheduled instances only count after an hour on Workers Paid |
| `DefaultRetention` | Optional `{ success_retention, error_retention }`, up to 30 days each |

The Workers Free plan has lower limits, such as 1,024 steps. When a value is over the limit of your plan, Cloudflare refuses it without saying which value is wrong.

Cloudflare counts the days of the week in a cron expression from 1 for Sunday to 7 for Saturday, where most cron tools use 0 for Sunday. Use names such as `MON` to avoid a mistake.

`notation plan` finds a workflow that was deleted outside Notation, and a change that was made outside Notation to its Worker, class or schedules. It doesn't compare the jurisdiction, limits, concurrency or retention with Cloudflare. When something other than Notation deploys the Worker, such as Wrangler, the workflow keeps running the previous version. It gets the Worker's current version the next time that Notation updates the workflow or deploys the Worker.

### `WorkflowsScriptTriggers`

`workflows.WorkflowsScriptTriggers` (`cloudflare/workflows/WorkflowsScriptTriggers`) requires `dependencies: { script }`, the Worker that owns the triggers. It takes `ScriptName` from that Worker, and `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. It accepts the config parameter `Triggers`, a list of 1 to 100 triggers. Each trigger has these properties:

| Property | Description |
| :--- | :--- |
| `Type` | Required type of the event |
| `Filter` | Optional values that the event must have. Each is a number, a boolean or a string of up to 1,024 characters. The keys depend on `Type` |
| `Targets` | Required list of 1 to 100 workflows, each as `{ ScriptName, WorkflowName }`. `ScriptName` is the Worker of the workflow, which can be another one than the owner |

Cloudflare accepts these types for repositories in Artifacts, with the filter keys `namespace` and `repo_name`, whose values are strings:

- `cf.artifacts.repo.created`, `cf.artifacts.repo.deleted`, `cf.artifacts.repo.forked` and `cf.artifacts.repo.imported`
- `cf.artifacts.repo.pushed`, `cf.artifacts.repo.cloned` and `cf.artifacts.repo.fetched`
- `cf.artifacts.repo.token.created` and `cf.artifacts.repo.token.revoked`

A Worker can have up to 5 triggers of the same type with different filters. Cloudflare doesn't document this limit, so Notation doesn't check it before deploy.

`notation plan` finds triggers that were changed or deleted outside Notation. The order of triggers and targets doesn't matter.

When a deploy replaces a target workflow, it deletes the triggers before the workflow and sets them again after it. Cloudflare has no triggers for the Worker in between, so an event in that time doesn't start an instance. If the deploy fails in between, the triggers are missing until the next deploy that succeeds.

When a target workflow was deleted outside Notation, deploy creates it again, but doesn't set the triggers again. It isn't known whether the old triggers start the new workflow. To set them again, replace the `WorkflowsScriptTriggers` with [`--replace`](../../cli/deploy.md).
