export * as apiGateway from "./api-gateway";
export * as cloudwatchLogs from "./cloudwatch-logs";
export * as dynamodb from "./dynamodb";
export * as lambda from "./lambda";
export * as eventBridge from "./event-bridge";
export * as iam from "./iam";
export * as s3 from "./s3";
export * as sns from "./sns";
export * as sqs from "./sqs";
export * as scheduler from "./scheduler";
export { checkCredentials, providerCredentials } from "./credentials";
// The CLI checks the target of a stage with these.
export { region } from "./config";
export { expectAwsAccount, getAwsAccountId } from "./context";
