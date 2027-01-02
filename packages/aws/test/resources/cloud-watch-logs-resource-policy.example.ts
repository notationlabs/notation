import { LambdaLogGroup } from "src/resources/lambda";

/** Lets services write to the log group of the test, and to no other. */
export function example(prefix: string) {
  const logGroup = new LambdaLogGroup("logs", { config: {} });
  const allow = (Service: string, ...Action: string[]) => ({
    PolicyName: prefix,
    PolicyDocument: {
      Version: "2012-10-17" as const,
      Statement: [
        {
          Effect: "Allow" as const,
          Principal: { Service },
          Action,
          Resource: logGroup
            .outputRef("logGroupName")
            .map((name) => `arn:aws:logs:*:*:log-group:${name}:*`),
        },
      ],
    },
  });
  return {
    dependencies: { logGroup },
    // CloudWatch Logs returns a list with one action as a string.
    config: allow("route53.amazonaws.com", "logs:PutLogEvents"),
    changed: allow(
      "es.amazonaws.com",
      "logs:PutLogEvents",
      "logs:CreateLogStream",
    ),
    drift: allow("events.amazonaws.com", "logs:CreateLogStream"),
  };
}
