import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";
import { setConfigFile } from "@notation/core";
import { compileInfra, compileRuntimeModules } from "../src/compile";

// Inside this package, so the project's imports of @notation/aws resolve
// from the package's node_modules, to the built package.
const tmpDir = fileURLToPath(new URL("../tmp", import.meta.url));

let root: string;

beforeEach(() => {
  mkdirSync(tmpDir, { recursive: true });
  root = realpathSync(mkdtempSync(path.join(tmpDir, "notation-e2e-")));
  writeFileSync(path.join(root, "notation.config.ts"), "export default {}");
  setConfigFile(path.join(root, "notation.config.ts"));
});

afterEach(() => {
  setConfigFile(undefined);
  rmSync(root, { recursive: true, force: true });
});

const write = (file: string, contents: string) => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), contents);
};

// A Standard Schema validator, so the project needs no validator library.
const schemaModule = `
  export const Order = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (value) =>
        typeof value?.id === "string"
          ? { value }
          : { issues: [{ message: "id must be a string" }] },
    },
  };
`;

it("deploys a declaration module as a lambda that reads its bound variables", async () => {
  write("shared/schema.ts", schemaModule);
  write(
    "runtime/process-orders.ts",
    `
    import { $lambda, DecodeError, sqs, type LambdaHandler } from "@notation/aws/lambda";
    import { ordersQueue } from "../infra/orders";

    export const lambda = $lambda({
      id: "process-orders",
      timeout: 5,
      event: () => sqs.bind(ordersQueue, { batchSize: 5 }),
      policy: () => [ordersQueue.grant(["SendMessage"])],
      env: () => ({ QUEUE_URL: ordersQueue.url, LOG_LEVEL: "info" }),
    });

    export const handler: LambdaHandler<typeof lambda> = async (event) => {
      const orders = [];
      for (const record of event.Records) {
        try {
          orders.push((await lambda.decode(record)).body);
        } catch (error) {
          if (!(error instanceof DecodeError)) throw error;
        }
      }
      console.log(JSON.stringify({ orders, env: lambda.env() }));
    };
    `,
  );
  write(
    "infra/orders.ts",
    `
    import { queue } from "@notation/aws/sqs";
    import { Order } from "../shared/schema";

    export const ordersQueue = queue({ id: "orders", schema: Order });
    `,
  );

  await compileRuntimeModules(
    (await compileInfra(path.join(root, "infra/orders.ts"))).modules,
  );

  // Evaluates the infra bundle, fills in the outputs that the lambda's params
  // need, and then calls the runtime bundle with the environment that a
  // deploy would give the lambda. A separate process gives the runtime bundle
  // a fresh environment and module cache.
  const script = `
    import { collectResourceGraph, resolveOutputRefs, deployLookup } from "@notation/resource";

    const graph = await collectResourceGraph(() => import("./dist/infra/orders.mjs"));
    const ofType = (type) => graph.resources.filter((r) => r.type === type);
    const [fn, ...otherFns] = ofType("aws/lambda/LambdaFunction");
    const [queue] = ofType("aws/sqs/Queue");
    queue.setOutput({ QueueUrl: "https://sqs/orders", QueueArn: "arn:orders", QueueName: "orders" });
    fn.dependencies.role.setOutput({ Arn: "arn:role" });
    fn.dependencies.zipFile.setOutput({ filePath: "fn.zip", fileSha256: "sha" });
    ofType("aws/lambda/LambdaLogGroup")[0].setOutput({ logGroupName: "/aws/lambda/process-orders" });
    const params = await fn.getParams();
    const [policy] = ofType("aws/lambda/LambdaRolePolicy");
    const statements = (await policy.getParams()).PolicyDocument.Statement;
    const mappings = ofType("aws/lambda/LambdaEventSourceMapping");

    Object.assign(process.env, params.Environment.Variables);
    const { handler } = await import("./dist/runtime/process-orders/index.mjs");
    const record = (messageId, body) => ({ messageId, body: JSON.stringify(body) });
    await handler({ Records: [record("1", { id: "o1" }), record("2", { id: 2 })] }, {});

    console.log(JSON.stringify({
      lambdas: 1 + otherFns.length,
      handler: params.Handler,
      timeout: params.Timeout,
      variables: params.Environment.Variables,
      actions: statements.flatMap((s) => s.Action),
      mappings: mappings.map((m) => m.id),
      zipSource: fn.dependencies.zipFile.config.sourceFilePath,
    }));
  `;
  const output = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { cwd: root, encoding: "utf8" },
  );
  const [logged, summary] = output.trim().split("\n");

  expect(JSON.parse(summary!)).toEqual({
    lambdas: 1,
    handler: "index.handler",
    timeout: 5,
    variables: { QUEUE_URL: "https://sqs/orders", LOG_LEVEL: "info" },
    actions: [
      "logs:CreateLogStream",
      "logs:PutLogEvents",
      "sqs:ReceiveMessage",
      "sqs:DeleteMessage",
      "sqs:GetQueueAttributes",
      "sqs:SendMessage",
    ],
    mappings: ["aws:sqs-mapping:orders:process-orders"],
    zipSource: "dist/runtime/process-orders/index.mjs",
  });
  expect(JSON.parse(logged!)).toEqual({
    orders: [{ id: "o1" }],
    env: { QUEUE_URL: "https://sqs/orders", LOG_LEVEL: "info" },
  });

  const bundle = readFileSync(
    path.join(root, "dist/runtime/process-orders/index.mjs"),
    "utf8",
  );
  expect(bundle).not.toMatch(/@aws-sdk|aws\.iac|LambdaGroup|ordersQueue/);
});

it("deploys a declaration module that makes its own route with apiGateway.bind(api).defineRoute({ auth })", async () => {
  write(
    "shared/schema.ts",
    `${schemaModule}
  export const Claims = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (value) =>
        typeof value?.sub === "string"
          ? { value }
          : { issues: [{ message: "sub must be a string" }] },
    },
  };
  `,
  );
  write(
    "runtime/create-order.ts",
    `
    import { $lambda, apiGateway, DecodeError, type LambdaHandler } from "@notation/aws/lambda";
    import { Order } from "../shared/schema";
    import { ordersApi, userAuth } from "../infra/api";

    export const lambda = $lambda({
      id: "create-order",
      event: () =>
        apiGateway.bind(ordersApi).defineRoute({ method: "POST", path: "/orders", schema: Order, auth: userAuth }),
    });

    export const handler: LambdaHandler<typeof lambda> = async (event) => {
      try {
        const { body: order, claims } = await lambda.decode(event);
        return { statusCode: 201, body: JSON.stringify({ order, user: claims.sub }) };
      } catch (error) {
        if (!(error instanceof DecodeError)) throw error;
        return { statusCode: 400, body: error.message };
      }
    };
    `,
  );
  write(
    "infra/api.ts",
    `
    import { api, jwtAuthorizer } from "@notation/aws/api-gateway";
    import { Claims } from "../shared/schema";

    export const ordersApi = api({ id: "orders-api" });
    export const userAuth = jwtAuthorizer({
      id: "user-auth",
      api: ordersApi,
      issuer: "https://issuer.example/",
      audience: ["orders"],
      claims: Claims,
    });
    `,
  );

  await compileRuntimeModules(
    (await compileInfra(path.join(root, "infra/api.ts"))).modules,
  );

  const script = `
    import { collectResourceGraph } from "@notation/resource";

    const graph = await collectResourceGraph(() => import("./dist/infra/api.mjs"));
    const ofType = (type) => graph.resources.filter((r) => r.type === type);
    const routes = ofType("aws/apiGateway/Route").map((r) => ({
      key: r.config.RouteKey,
      type: r.config.AuthorizationType,
      auth: r.dependencies.auth?.id,
    }));

    const { handler } = await import("./dist/runtime/create-order/index.mjs");
    const request = (sub) => ({
      body: JSON.stringify({ id: "o1" }),
      isBase64Encoded: false,
      requestContext: { authorizer: { jwt: { claims: { sub } } } },
    });
    const responses = [await handler(request("u1"), {}), await handler(request(1), {})];
    console.log(JSON.stringify({ routes, responses }));
  `;
  const output = execFileSync(
    process.execPath,
    ["--input-type=module", "-e", script],
    { cwd: root, encoding: "utf8" },
  );
  const result = JSON.parse(output.trim().split("\n").at(-1)!);

  expect(result.routes).toEqual([
    {
      key: "POST /orders",
      type: "JWT",
      auth: "aws:api-authorizer:orders-api:user-auth",
    },
  ]);
  expect(result.responses).toEqual([
    { statusCode: 201, body: '{"order":{"id":"o1"},"user":"u1"}' },
    {
      statusCode: 400,
      body: "The request's JWT claims are not valid: sub must be a string",
    },
  ]);

  const bundle = readFileSync(
    path.join(root, "dist/runtime/create-order/index.mjs"),
    "utf8",
  );
  expect(bundle).toContain("apiGateway.bind({}).defineRoute({");
  expect(bundle).toContain("auth: { claims: Claims }");
  expect(bundle).not.toMatch(
    /@aws-sdk|aws\.iac|LambdaGroup|ordersApi|userAuth|issuer\.example/,
  );
});
