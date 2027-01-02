import { LambdaAlias, LambdaRolePolicy } from "src/resources/lambda";
import { Queue } from "src/resources/sqs";
import { lambdaFunction } from "../lambda-function";

export const example = (prefix: string) => {
  const { role, fn } = lambdaFunction(prefix);
  const queue = new Queue("results", { config: {} });
  const Destination = queue.outputRef("QueueArn");
  // A new policy takes some seconds to apply, and Lambda refuses the config
  // until then, so the first deploy also checks that it tries again.
  const policy = new LambdaRolePolicy("send", {
    config: {
      RoleName: role.outputRef("RoleName"),
      PolicyName: "send",
      PolicyDocument: {
        Version: "2012-10-17",
        Statement: [
          { Effect: "Allow", Action: "sqs:SendMessage", Resource: Destination },
        ],
      },
    },
    dependencies: { role },
  });
  const alias = new LambdaAlias("alias", {
    config: {
      FunctionName: fn.outputRef("FunctionName"),
      Name: "live",
      FunctionVersion: "$LATEST",
    },
  });
  const fixed = {
    FunctionName: alias.outputRef("FunctionName"),
    Qualifier: alias.outputRef("Name"),
  };
  return {
    dependencies: { policy },
    config: {
      ...fixed,
      MaximumRetryAttempts: 1,
      DestinationConfig: { OnFailure: { Destination } },
    },
    changed: {
      ...fixed,
      MaximumRetryAttempts: 0,
      MaximumEventAgeInSeconds: 3600,
      DestinationConfig: {
        OnSuccess: { Destination },
        OnFailure: { Destination },
      },
    },
    drift: {
      ...fixed,
      MaximumRetryAttempts: 2,
      MaximumEventAgeInSeconds: 60,
      DestinationConfig: { OnSuccess: { Destination } },
    },
  };
};
