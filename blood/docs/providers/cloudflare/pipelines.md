# Pipelines

Cloudflare Pipelines moves events into storage. A stream receives the events, a sink describes where to store them, and a pipeline is the SQL that reads from a stream and writes to a sink.

> **`pipelines_pipeline` is Untested.** Notation has no live test for it, because Pipelines needs a paid plan. Try it on a stage without production events first. Plan and deploy refuse any change that would replace a pipeline. You can still destroy it.

Deploying a pipeline requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with two permissions on the account, **Pipelines Write** and **Workers R2 Storage Write** (see [Cloudflare Overview](./overview.md)).

**Blood has no function for streams and sinks yet.** Create them with [Cloudflare's API](https://developers.cloudflare.com/api/), or the stream with the [TypeScript resource](../../../../docs/providers/cloudflare/pipelines.md), before you deploy the pipeline.

## Declare a pipeline

Call `notation.cloudflare.pipelines_pipeline` inside an infrastructure function that `needs { notation.cloudflare.Infra }`. This pipeline writes the events of the stream `shop_orders` to the sink `orders_sink`:

```blood [infra/orders.blood]
pub fn declare_orders() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.pipelines_pipeline(
        id: "orders",
        name: "shop_${notation.Infra.stage()}_orders",
        sql: "INSERT INTO orders_sink SELECT id, total FROM shop_orders",
    )
}
```

`name` must be unique in the account. It can't have a hyphen, so a stage with a hyphen doesn't work here.

`sql` has one or more `INSERT INTO sink SELECT ... FROM stream` statements, separated by semicolons. It can filter and change events, but can't join or aggregate them. Cloudflare refuses wrong SQL with the message `Internal Server Error`. To see what is wrong, send the SQL to `validate_sql` of Cloudflare's API.

## Change or delete a pipeline

Cloudflare can't change a pipeline, so deploy refuses a new `name` or `sql`. To change one, remove the pipeline and deploy, then declare it again. The stream and the sink stay.

> **Deleting a pipeline can lose events.** Events that the pipeline has read but not written yet are lost, and a new pipeline doesn't read them again. Stop sending events and wait until the sink has written its files. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete.

Deploy never takes over an existing pipeline. The create fails if the account already has a pipeline with the name.

## Reference

`pipelines_pipeline(options: PipelinesPipelineOptions) -> PipelinesPipeline` declares `cloudflare/pipelines/PipelinesPipeline`. `pipeline_id()` returns its ID. The function derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and deploy refuses to move a pipeline to another account.

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, of 1 to 64 bytes |
| `name` | Required, immutable name of 1 to 128 letters, digits and `_`, unique in the account |
| `sql` | Required, immutable SQL statements |
