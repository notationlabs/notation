import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setBeforeChange } from "@notation/resource";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import {
  apiGatewayV2Client,
  cloudWatchLogsClient,
  eventBridgeClient,
  iamClient,
  lambdaClient,
  sqsClient,
} from "src/resources/utils/aws-clients";

let endpoint: string;
let lost = false;
const requests: string[] = [];
const server = createServer((request, response) => {
  request.resume();
  // STS verifies the signer before the service request under test.
  if (request.headers.authorization?.includes("/sts/aws4_request")) {
    response.end(
      "<GetCallerIdentityResponse><GetCallerIdentityResult><Arn>arn:aws:iam::123456789012:user/test</Arn><Account>123456789012</Account></GetCallerIdentityResult></GetCallerIdentityResponse>",
    );
    return;
  }
  requests.push(request.method!);
  if (requests.length === 1) {
    // The SDK will retry this response. Another deployment takes over
    // before the next attempt.
    lost = true;
    response.writeHead(500, {
      "content-type": "application/json",
      "x-amzn-errortype": "ServiceException",
    });
    response.end('{"message":"temporary failure"}');
  } else {
    response.writeHead(204);
    response.end();
  }
});

beforeAll(async () => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  endpoint = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  vi.stubEnv("AWS_ENDPOINT_URL", endpoint);
  vi.stubEnv("AWS_MAX_ATTEMPTS", "2");
  vi.stubEnv("AWS_EC2_METADATA_DISABLED", "true");
  vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
});

afterEach(() => {
  requests.length = 0;
  lost = false;
  setBeforeChange(async () => {});
});

afterAll(() => {
  server.close();
  vi.unstubAllEnvs();
});

// This suite must exercise the strict transport hook with the locked SDKs.
// We supply no cancellation signal, so the public API alone cannot stop a retry.
it.each([
  {
    service: "Lambda",
    method: "DELETE",
    send: () => lambdaClient().deleteFunction({ FunctionName: "checkout" }),
  },
  {
    service: "API Gateway",
    method: "DELETE",
    send: () => apiGatewayV2Client().deleteApi({ ApiId: "checkout" }),
  },
  {
    service: "CloudWatch Logs",
    method: "POST",
    send: () => cloudWatchLogsClient().deleteLogGroup({ logGroupName: "app" }),
  },
  {
    service: "EventBridge",
    method: "POST",
    send: () => eventBridgeClient().deleteEventBus({ Name: "orders" }),
  },
  {
    service: "IAM",
    method: "POST",
    send: () => iamClient().deleteRole({ RoleName: "checkout" }),
  },
  {
    service: "SQS",
    method: "POST",
    send: () => sqsClient().deleteQueue({ QueueUrl: endpoint + "/123/orders" }),
  },
])(
  "stops the SDK retry of a $service change after takeover",
  async ({ method, send }) => {
    setBeforeChange(async () => {
      if (lost) throw new Error("lost the deployment lock");
    });
    await expect(send()).rejects.toThrow("lost the deployment lock");
    expect(requests).toEqual([method]);
  },
);

it("checks again before sending an upload after credential resolution", async () => {
  let checks = 0;
  setBeforeChange(async () => {
    if (++checks > 1) throw new Error("lost the deployment lock");
  });
  await expect(
    lambdaClient().updateFunctionCode({
      FunctionName: "checkout",
      ZipFile: new Uint8Array([1, 2, 3]),
    }),
  ).rejects.toThrow("lost the deployment lock");
  expect(requests).toEqual([]);
});

it("allows the SDK to retry while the lease is held", async () => {
  const check = vi.fn(async () => {});
  setBeforeChange(check);
  await lambdaClient().deleteFunction({ FunctionName: "checkout" });
  expect(requests).toEqual(["DELETE", "DELETE"]);
  expect(check).toHaveBeenCalledTimes(3);
});
