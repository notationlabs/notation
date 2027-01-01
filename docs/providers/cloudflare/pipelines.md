# Pipelines

Cloudflare Pipelines moves events into storage. A stream receives the events, a sink describes where to store them, and a pipeline is the SQL statement that reads from a stream and writes to a sink. Notation manages streams and pipelines. It can't create sinks yet, so create them with [Cloudflare's API](https://developers.cloudflare.com/api/).

Deploying them requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with two permissions on the account, **Pipelines Write** and **Workers R2 Storage Write** (see [Cloudflare Overview](./overview.md)). Cloudflare refuses the calls of a token that has only one of them. Cloudflare documents Pipelines as available on the Workers Paid plan.

## Declare a stream

Declare a stream with `pipelines.PipelinesStream` from `@notation/cloudflare/resources`. This stream receives the orders of a shop:

```ts [infra/orders.ts]
import { deployment } from "@notation/core";
import { pipelines } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const orders = new pipelines.PipelinesStream("stream:orders", {
  config: {
    StreamName: `${app}_${stage}_orders`.replaceAll("-", "_"), // ← no hyphens
    Schema: {
      fields: [
        { name: "id", type: "string", required: true },
        { name: "placed_at", type: "timestamp" },
        { name: "total", type: "float64" },
      ],
    },
    HttpAuthentication: true,
  },
});
```

Put the app and stage in `StreamName`, because deploy fails when the account already has a stream with the name. Names that differ only by case count as the same name. The SQL of a pipeline refers to the stream by this name.

Cloudflare gives each stream an ID, which is the output `StreamId`. A Worker's `pipelines` binding names the stream by this ID. Notation can't add that binding to a Worker yet.

## Send events over HTTP

The output `Endpoint` is the URL that receives events. Send a `POST` request with a JSON array of events:

```sh [Terminal]
curl "$ENDPOINT" \
  -H "Authorization: Bearer $PIPELINES_TOKEN" \
  -H "Content-Type: application/json" \
  -d '[{ "id": "o-1", "placed_at": "2026-12-29T10:00:00Z", "total": 25.5 }]'
```

`PIPELINES_TOKEN` is an API token with the **Pipelines Send** permission. **Without `HttpAuthentication: true`, the endpoint accepts events without a token**, so anyone who knows the URL can send them.

To let scripts on your website send events from a browser, list the website's origin in `CorsOrigins`, such as `["https://shop.example.com"]`. This doesn't restrict other clients.

If only Workers send events, set `HttpEnabled: false`. The stream then has no `Endpoint`. Cloudflare reports authentication and CORS origins as unset for such a stream, whatever it was sent, so deploy fails when `HttpAuthentication` is `true` or `CorsOrigins` has an entry. A stream needs HTTP or the Worker binding, so deploy also fails when `HttpEnabled` and `WorkerBindingEnabled` are both `false`.

## Describe the events

Each entry of `Schema.fields` is a column with a `name` and a `type`:

| `type` | Also takes |
| :--- | :--- |
| `"string"`, `"int32"`, `"int64"`, `"float32"`, `"float64"`, `"bool"`, `"json"`, `"binary"` | |
| `"timestamp"` | `unit`: `"second"`, `"millisecond"`, `"microsecond"` or `"nanosecond"` |
| `"struct"` | `fields`, required: the fields of the object, in the same form as the columns |
| `"list"` | `items`, required: the type of the entries, such as `{ type: "string" }` |

Set `required: true` on a field that every event must have.

An event can have a timestamp as an RFC 3339 string or as a number. Cloudflare reads a number in the `unit` of the field, and in milliseconds when the field has no `unit`.

**Cloudflare accepts events that don't match the schema, and drops them later.** The endpoint answers with success and counts them as committed. To find dropped events, query the `pipelinesUserErrorsAdaptiveGroups` dataset of Cloudflare's GraphQL API.

A stream without a `Schema` has a single required JSON column, `value`. Send each event as `{ "value": ... }`. Cloudflare also accepts other objects, but drops an event without `value`, and every key other than `value`.

## Declare a pipeline

> `PipelinesPipeline` is **Untested**. Notation has no live test for it, because Pipelines needs a paid plan. Try it on a stage without production events first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) a pipeline, even with `--override-loss-protection`. You can still destroy it.

A pipeline reads the events of a stream, and writes them to a sink. Declare one with `pipelines.PipelinesPipeline`. Create the sink first. This pipeline writes the orders to the sink `orders_sink`:

```ts [infra/orders.ts]
export const ordersPipeline = new pipelines.PipelinesPipeline(
  "pipeline:orders",
  {
    dependencies: { orders }, // ← creates the stream before the pipeline
    config: {
      PipelineName: `${app}_${stage}_orders`.replaceAll("-", "_"),
      Sql: `INSERT INTO orders_sink SELECT id, total FROM ${streamName}`,
    },
  },
);
```

`streamName` is the `StreamName` of the stream. Always list the stream in `dependencies`, because Notation doesn't read the SQL. Deploy then creates the stream before the pipeline, and deletes it after the pipeline.

`Sql` has one or more `INSERT INTO sink SELECT ... FROM stream` statements, separated by semicolons. It can filter and change events, but can't join or aggregate them. Cloudflare refuses wrong SQL with the message `Internal Server Error`. To see what is wrong, send the SQL to `validate_sql` of Cloudflare's API.

**Cloudflare can't change a pipeline**, so deploy refuses a new `PipelineName` or `Sql`. To change one, remove the pipeline and deploy, then declare it again. The stream and the sink stay. Notation also doesn't move a pipeline to a new version of its sink. Call `update_tables` of Cloudflare's API after you change the credentials of a sink.

> **Deleting a pipeline can lose events.** Events that the pipeline has read but not written yet are lost, and a new pipeline doesn't read them again. Stop sending events and wait until the sink has written its files. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete.

## Change a stream

Deploy changes the HTTP settings and `WorkerBindingEnabled` in place. A change can take a few minutes to reach the endpoint and the Workers.

`notation plan` finds these settings when they were changed outside Notation, and finds a stream that was deleted. The next deploy sets them back, or creates a new stream.

Cloudflare can't change the name, the jurisdiction or the schema of a stream. To apply such a change, Notation has to delete the stream and create another one, so `notation plan` and `notation deploy` fail when `StreamName`, `Jurisdiction` or `Schema` changes. To keep receiving events, use a second stream:

1. Declare another `PipelinesStream` with a new ID and a new `StreamName`, and deploy.
2. Create a pipeline that reads from the new stream, and send your events to the new stream.
3. When the old pipeline has processed the remaining events, delete it. Then remove the old stream from your code, and deploy.

If you don't need the events that are still in the stream, replace it. Delete the pipelines that use the stream, then plan the replace:

```sh [Terminal]
@pm.run("notation", "plan --replace stream:orders --override-loss-protection stream:orders")
```

The plan ends with the [`notation deploy`](../../cli/deploy.md) command that replaces the stream. The new stream has another `StreamId` and `Endpoint`. A Worker that binds the old stream doesn't move to the new one, even if both have the same name.

A change to `CLOUDFLARE_ACCOUNT_ID` always fails, because a stream can't move to another account. Set it back, or deploy to another stage.

## Delete a stream

Deploy deletes a stream that you remove from your code, and [`notation destroy`](../../cli/destroy.md) deletes all streams of the deployment. Cloudflare deletes the events in the stream that no pipeline has processed.

Cloudflare refuses to delete a stream that a pipeline uses. Delete the pipeline, then run the command again. Cloudflare doesn't refuse the delete when a Worker binds the stream. The Worker's `send` calls then fail.

## Reference

### `PipelinesStream`

`pipelines.PipelinesStream` (`cloudflare/pipelines/PipelinesStream`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `StreamName` | Required, immutable name of 1 to 128 letters (`a-z`, `A-Z`), digits and `_`, unique in the account |
| `Schema` | Immutable columns of the stream, as `{ fields }`. Defaults to one required JSON column, `value` |
| `Jurisdiction` | Immutable. `"default"` or `"fedramp"`. Defaults to `"default"`. Cloudflare refuses `"fedramp"` for accounts that can't use it |
| `HttpEnabled` | Whether the stream receives events over HTTP. Defaults to `true` |
| `HttpAuthentication` | Whether the endpoint needs an API token with the Pipelines Send permission. Defaults to `false` |
| `CorsOrigins` | At most 5 origins that browsers may send events from. Each is `*`, or an `http` or `https` URL without a path or a trailing slash. Defaults to `[]` |
| `WorkerBindingEnabled` | Whether Workers can send events through a binding. Defaults to `true` |

Read the outputs with `.outputRef(...)`:

| Output | Description |
| :--- | :--- |
| `StreamId` | The ID that Cloudflare gives the stream |
| `Endpoint` | The URL that receives events. A stream with `HttpEnabled: false` has none |

### `PipelinesPipeline`

`pipelines.PipelinesPipeline` (`cloudflare/pipelines/PipelinesPipeline`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `PipelineName` | Required, immutable name of 1 to 128 letters (`a-z`, `A-Z`), digits and `_`, unique in the account |
| `Sql` | Required, immutable SQL statements |

The output `PipelineId` is the ID that Cloudflare gives the pipeline. An account can have 20 pipelines.
