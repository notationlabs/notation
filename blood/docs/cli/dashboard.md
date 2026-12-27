# notation dashboard

The dashboard shows a stage's recorded resources as the deployment runs. The native command launches the dashboard provided by `@notation/cli`.

## Inspect local records

Build the repository's TypeScript packages as in the [quickstart](../core/quickstart.md). In one terminal, start the dashboard from `blood/examples/shop`.

```sh [Terminal]
CLOUDFLARE_ACCOUNT_ID=local notation dashboard --stage dev
```

Open [localhost:6682](http://localhost:6682). In another terminal in the same package, deploy to the local preview.

```sh [Terminal]
CLOUDFLARE_ACCOUNT_ID=local notation deploy --stage dev
```

Both commands use the records under `.notation/fake`. A deployment that finishes before you open the dashboard is still visible in those records.

## Inspect a live stage

Use the same configuration and storage settings as the deployment.

```sh [Terminal]
notation dashboard --stage dev --live
```

For shared state the client needs the original token. For local SQLite check `NOTATION_DATABASE_PATH`, particularly when inspecting an app from another checkout. A stateless app has no records to display.

Use [plan](./plan.md) to compare what is recorded with what you have declared. Use [viz](./viz.md) to see dependencies even before the first deployment.
