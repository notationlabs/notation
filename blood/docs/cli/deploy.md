# notation deploy

Deploy brings a stage into line with the declarations. For a native Blood app, a plain `notation deploy` uses local records in `.notation/fake` and assumes each provider operation succeeds. Add `--live` to manage real infrastructure.

## Apply a stage

Check the stage and plan first. In this example the engine can run two independent changes at once.

```sh [Terminal]
notation plan --stage dev --live
notation deploy --stage dev --live --concurrency 2
```

A live deployment builds the functions, takes the stage lock and resolves the graph. When a dependency finishes, its outputs become available to the resources that depend on it. An error can leave completed changes in place. Keep the [state records](../core/state.md) and rerun the command to [recover](../core/recovery.md).

## Deploy an existing build

Build once and use that build in a separate step.

```sh [Terminal]
notation compile --stage dev
notation deploy --stage dev --live --no-compile
```

Keep the generated files together. The compiled declaration program still runs for the selected stage. See [compile](./compile.md) for the tools a build needs.

## Request a replacement

First run `notation plan --live --replace <id>`. Inspect the affected resources and use the hash in the command the plan prints. The hash identifies the instance you inspected. If somebody replaces it before you deploy, the check fails.

A replacement that can lose protected data requires a separate `--override-loss-protection <id>`. Use that only for an explicit replacement after deciding how to handle the data. The override does not authorise an unrelated change to an immutable parameter.

## Supply a one-time credential

For a provider that supports only manual rotation, put the new value in an environment variable. Pass the variable's name to the plan.

```sh [Terminal]
notation plan --live --credential author.apiKey=AUTHOR_KEY
```

Use the resulting command with its instance hash. Deploy reads `AUTHOR_KEY` and sends the credential to the affected consumers. Keep the secret itself out of shell arguments.

## Limit provider reads

A normal live deploy checks unchanged resources for [drift](../core/reconciliation.md). `--no-drift-detection` skips those checks for this run. A provider can still read a resource to confirm creation or finish an interrupted operation.

## Follow the result

`--json` emits one event per line. Read the exit status as well as the events. If the command fails, check the resource ID and the operation that failed before retrying. Use [dashboard](./dashboard.md) to see the recorded results.
