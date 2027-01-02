import { CloudWatchLogs } from "@notation/blueprints-aws-cloudwatch-logs";
import { APIGatewayV2 } from "@notation/blueprints-aws-apigatewayv2";
import { DynamoDB } from "@notation/blueprints-aws-dynamodb";
import { IAM } from "@notation/blueprints-aws-iam";
import { Lambda } from "@notation/blueprints-aws-lambda";
import { EventBridge } from "@notation/blueprints-aws-eventbridge";
import { EventBridgeScheduler } from "@notation/blueprints-aws-scheduler";
import { S3 } from "@notation/blueprints-aws-s3";
import { SNS } from "@notation/blueprints-aws-sns";
import { SQS } from "@notation/blueprints-aws-sqs";
import { checked, options } from "./checked-client";

export const cloudWatchLogsClient = checked(
  "cloudwatch-logs",
  () => new CloudWatchLogs(options()),
);
export const lambdaClient = checked("lambda", () => new Lambda(options()));
export const apiGatewayV2Client = checked(
  "apigatewayv2",
  () => new APIGatewayV2(options()),
);
export const dynamoDbClient = checked(
  "dynamodb",
  () => new DynamoDB(options()),
);
// Generated resources use the name that codegen derives from the service.
export const dynamoDBClient = dynamoDbClient;
export const iamClient = checked("iam", () => new IAM(options()));
export const eventBridgeClient = checked(
  "eventbridge",
  () => new EventBridge(options()),
);
export const eventBridgeSchedulerClient = checked(
  "scheduler",
  () => new EventBridgeScheduler(options()),
);
export const s3Client = checked("s3", () => new S3(options()));
export const snsClient = checked("sns", () => new SNS(options()));
export const sqsClient = checked("sqs", () => new SQS(options()));
