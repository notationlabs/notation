import { STSClient } from "@aws-sdk/client-sts";
import { CloudWatchLogs } from "@notation/blueprints-aws-cloudwatch-logs";
import { APIGatewayV2 } from "@notation/blueprints-aws-apigatewayv2";
import { IAM } from "@notation/blueprints-aws-iam";
import { Lambda } from "@notation/blueprints-aws-lambda";
import { beforeChange } from "@notation/resource";
import { region } from "src/resources/config";
import { EventBridge } from "@notation/blueprints-aws-eventbridge";
import { SQS } from "@notation/blueprints-aws-sqs";

// Constructing an SDK client reads the AWS config files and environment, so
// each client is constructed on the first call and reused after that. Then
// importing a module that uses a client has no side effects.
function lazy<T>(create: () => T): () => T {
  let client: T | undefined;
  return () => (client ??= create());
}

const READ = /^(get|list|describe)/;

/** Makes each method of `client` that changes something confirm the lock. */
function checked<T extends object>(client: T): T {
  for (const [name, method] of Object.entries(client)) {
    if (READ.test(name)) continue;
    // A proxy, because `matchError` reads a property of the method.
    const change = new Proxy(method, {
      async apply(target, self, args) {
        await beforeChange();
        return Reflect.apply(target, self, args);
      },
    });
    Object.assign(client, { [name]: change });
  }
  return client;
}

export const stsClient = lazy(() => new STSClient({ region: region() }));
export const cloudWatchLogsClient = lazy(() =>
  checked(new CloudWatchLogs({ region: region() })),
);
export const lambdaClient = lazy(() =>
  checked(new Lambda({ region: region() })),
);
export const apiGatewayV2Client = lazy(() =>
  checked(new APIGatewayV2({ region: region() })),
);
export const iamClient = lazy(() => checked(new IAM({ region: region() })));
export const eventBridgeClient = lazy(() =>
  checked(new EventBridge({ region: region() })),
);
export const sqsClient = lazy(() => checked(new SQS({ region: region() })));
