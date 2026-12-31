import { createRequire } from "node:module";
import { verifiedCredentials } from "../context";
import { CloudWatchLogs } from "@notation/blueprints-aws-cloudwatch-logs";
import { APIGatewayV2 } from "@notation/blueprints-aws-apigatewayv2";
import { DynamoDB } from "@notation/blueprints-aws-dynamodb";
import { IAM } from "@notation/blueprints-aws-iam";
import { Lambda } from "@notation/blueprints-aws-lambda";
import { beforeChange, changeSignal } from "@notation/resource";
import { region } from "src/resources/config";
import { EventBridge } from "@notation/blueprints-aws-eventbridge";
import { EventBridgeScheduler } from "@notation/blueprints-aws-scheduler";
import { S3 } from "@notation/blueprints-aws-s3";
import { SNS } from "@notation/blueprints-aws-sns";
import { SQS } from "@notation/blueprints-aws-sqs";

// Constructing an SDK client reads the AWS config files and environment, so
// each client is constructed on the first call and reused after that. Then
// importing a module that uses a client has no side effects.
function lazy<T>(create: () => T): () => T {
  let client: T | undefined;
  return () => (client ??= create());
}

const READ = /^(get|head|list|describe)/;

// Stop a lost run before the SDK starts resolving credentials.
function guardMethods<T extends object>(client: T, strict: boolean): T {
  for (const [name, method] of Object.entries(client)) {
    if (READ.test(name)) continue;
    // A proxy, because `matchError` reads a property of the method.
    const change = new Proxy(method, {
      async apply(target, self, args) {
        await beforeChange();
        if (!strict) {
          const signal = changeSignal();
          if (signal) {
            const options = args[1];
            const caller = options?.abortSignal;
            args[1] = {
              ...options,
              abortSignal: caller ? AbortSignal.any([caller, signal]) : signal,
            };
          }
        }
        return Reflect.apply(target, self, args);
      },
    });
    Object.assign(client, { [name]: change });
  }
  return client;
}

// Blueprints owns the SDK client. Only its abortSignal is public. In
// SDK versions that use Smithy's Node transport we can also check each
// attempt after signing, even if the process slept during a retry delay.
function checked<T extends object>(service: string, create: () => T): () => T {
  return lazy(() => {
    const restore = interceptTransport(service);
    let client: T;
    let strict: boolean;
    try {
      client = create();
    } finally {
      strict = restore?.() ?? false;
    }
    return guardMethods(client, strict);
  });
}

// Each service can have its own copy of Smithy. Install the hook only
// during synchronous construction. A bundled SDK can skip this factory.
function interceptTransport(service: string): (() => boolean) | undefined {
  try {
    const blueprint = createRequire(
      import.meta.resolve(`@notation/blueprints-aws-${service}`),
    );
    const sdk = createRequire(blueprint.resolve(`@aws-sdk/client-${service}`));
    const { NodeHttpHandler } = sdk(
      "@smithy/node-http-handler",
    ) as typeof import("@smithy/node-http-handler");
    const original = NodeHttpHandler.create;
    if (typeof original !== "function") return;
    let installed = false;
    NodeHttpHandler.create = function (...args) {
      const handler = original.apply(this, args);
      try {
        const send = handler.handle.bind(handler);
        handler.handle = async (request, options) => {
          // AWS also uses POST for some reads.
          if (request.method !== "GET" && request.method !== "HEAD") {
            await beforeChange();
          }
          return send(request, options);
        };
        installed = true;
      } catch {
        // A read-only handler still supports the public abort signal.
      }
      return handler;
    };
    return () => {
      NodeHttpHandler.create = original;
      return installed;
    };
  } catch {
    // The SDK can move the handler or stop exporting it.
    return undefined;
  }
}

const options = () => ({
  region: region(),
  credentials: () => verifiedCredentials(),
});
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
