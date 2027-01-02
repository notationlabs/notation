import { LambdaLogGroup } from "src/resources/lambda";

/** Nothing writes to the stream, so it has no events to lose. */
export function example(prefix: string) {
  const logGroup = new LambdaLogGroup("logs", { config: {} });
  const LogGroupName = logGroup.outputRef("logGroupName");
  return {
    dependencies: { logGroup },
    config: { LogGroupName, LogStreamName: prefix },
    changed: { LogGroupName, LogStreamName: `${prefix}-2` },
    refusesReplace: "would delete its log events",
  };
}
