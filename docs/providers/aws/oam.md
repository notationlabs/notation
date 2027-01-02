# CloudWatch Observability Access Manager

Observability Access Manager shares the metrics, logs and traces of several accounts with one monitoring account. The monitoring account has a sink, and each source account has a link to it.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class              | Manages                                  | Status       |
| :----------------- | :--------------------------------------- | :----------- |
| [`OAMSink`](#sink) | Where a monitoring account receives data | **Untested** |
| [`OAMLink`](#link) | What a source account shares with a sink | **Untested** |

CloudWatch Observability Access Manager is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-oam")
```

Import the classes from the path of the service, `@notation/aws/resources/oam`.

Notation doesn't manage the tags of sinks and links, because AWS's documentation disagrees about whether a read returns them.

## Sink

Deploy the sink in the monitoring account. An account can have one sink per Region:

```ts [infra/monitoring.ts]
import { OAMSink } from "@notation/aws/resources/oam";

export const sink = new OAMSink("monitoring:sink", {
  config: { Name: "monitoring" },
});
```

Notation doesn't manage the sink policy, which says which accounts can link to the sink. Add it outside Notation before you deploy a link.

**A delete of the sink also deletes its policy.** AWS refuses the delete while the sink has links. `Name` can't change.

## Link

Deploy the link in the source account, in the same Region as the sink:

```ts [infra/observability.ts]
import { OAMLink } from "@notation/aws/resources/oam";

export const link = new OAMLink("observability:link", {
  config: {
    SinkArn:
      "arn:aws:oam:eu-west-1:123456789012:sink/a1b2c3d4-5678-90ab-cdef-example11111",
    LabelTemplate: "$AccountName",
    ResourceTypes: ["AWS::CloudWatch::Metric", "AWS::Logs::LogGroup"],
    LinkConfiguration: {
      LogGroupConfiguration: { Filter: "LogGroupName LIKE 'shop-%'" },
    },
  },
});
```

`SinkArn` and `LabelTemplate` can't change. Deploy can change `ResourceTypes` and `LinkConfiguration`. After a delete, the monitoring account can no longer see the data.

`LinkConfiguration` is required. Use `{}` to share everything of the types in `ResourceTypes`, or set a `Filter` in `LogGroupConfiguration` or `MetricConfiguration`. **To remove a filter, set it to `"*"` and deploy before you take it out of your code.** If you only take it out, AWS might keep the filter.

## Permissions

Deploy needs the permissions `CreateSink`, `GetSink` and `DeleteSink` of `oam` for a sink, and `CreateLink`, `GetLink`, `UpdateLink` and `DeleteLink` for a link. Add `oam:ListTagsForResource`, because a read might include the tags.

A link also needs a permission for each type that it shares, such as `cloudwatch:Link` for metrics, `logs:Link` for log groups and `xray:Link` for traces.
