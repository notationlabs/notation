import { LambdaLogGroup } from "src/resources/lambda";

/** Nothing runs the query, so it scans no logs. */
export function example(prefix: string) {
  const logGroup = new LambdaLogGroup("logs", { config: {} });
  const config = {
    Name: `${prefix}/errors`,
    QueryString: "fields @message | filter @message like /{{level}}/",
    QueryLanguage: "CWLI" as const,
    LogGroupNames: [logGroup.outputRef("logGroupName")],
    Parameters: [
      { name: "level", defaultValue: "ERROR", description: "The level" },
    ],
  };
  return {
    dependencies: { logGroup },
    config,
    // Another name and no log groups or parameters.
    changed: {
      Name: `${prefix}/latest`,
      QueryString: "fields @timestamp, @message",
      QueryLanguage: "CWLI" as const,
      Parameters: [],
    },
    drift: { ...config, Name: `${prefix}/outside` },
  };
}
