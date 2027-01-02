# Amazon CloudWatch Logs

A log stream holds the log events of one source, inside a log group. Most AWS services make their own streams. Declare one for a program that writes to a fixed stream.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production logs first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CloudWatchLogsLogStream`](#log-stream) | A log stream in a log group | **Untested** |

## Log stream

Import `cloudWatchLogs` from `@notation/aws/resources`. The log group must exist:

```ts [infra/logs.ts]
import { cloudWatchLogs } from "@notation/aws/resources";

export const importer = new cloudWatchLogs.CloudWatchLogsLogStream("logs:importer", {
  config: { LogGroupName: "/shop/jobs", LogStreamName: "importer" },
});
```

- **Deleting the stream deletes its log events.**
- Both names are fixed. Deploy refuses a stream that already exists.
- **Use it in log groups with few streams.** To find the stream, deploy lists the streams of the group page by page, which is slow in a group with thousands of them.

Deploy needs the permissions `CreateLogStream`, `DescribeLogStreams` and `DeleteLogStream` of `logs`.
