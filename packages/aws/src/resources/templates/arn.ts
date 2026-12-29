import { getAwsAccountId } from "src/resources/context";
import { awsPartition } from "@notation/utils";
import { region } from "src/resources/config";

export const getLambdaInvocationUri = (arn: string) => {
  return `arn:${awsPartition(region())}:apigateway:${region()}:lambda:path/2015-03-31/functions/${arn}/invocations`;
};

/** The ARN that matches every stage, method and path of an HTTP API. */
export const executeApiSourceArn = async (apiId: string) => {
  const accountId = await getAwsAccountId();
  return `arn:${awsPartition(region())}:execute-api:${region()}:${accountId}:${apiId}/*/*`;
};
