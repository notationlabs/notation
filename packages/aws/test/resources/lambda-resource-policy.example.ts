import { getAwsAccountId } from "src/resources/context";
import { lambdaFunction } from "../lambda-function";

const account = await getAwsAccountId();

export const example = (prefix: string) => {
  const { fn } = lambdaFunction(prefix);
  const ResourceArn = fn.outputRef("FunctionArn");
  // Only the account that owns the function gets access.
  const statement = (Sid: string, Action: string | string[]) => ({
    Sid,
    Effect: "Allow" as const,
    // Lambda returns the ARN of the account's root, and "true" as text. The
    // second deploy of the test checks that this is no change.
    Principal: { AWS: account },
    Action,
    Resource: ResourceArn,
    Condition: { Bool: { "aws:SecureTransport": true } },
  });
  const policy = (...Statement: ReturnType<typeof statement>[]) => ({
    ResourceArn,
    Policy: { Version: "2012-10-17" as const, Statement },
  });
  return {
    config: policy(
      statement("one", "lambda:InvokeFunction"),
      statement("two", ["lambda:GetFunction"]),
    ),
    changed: policy(
      statement("three", "lambda:InvokeFunction"),
      statement("one", ["lambda:InvokeFunction", "lambda:GetFunction"]),
    ),
    // Deploy never removes a statement that it didn't write, so this changes
    // one of its own.
    drift: policy(statement("one", "lambda:GetFunctionConfiguration")),
  };
};
