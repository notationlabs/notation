import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { setBeforeChange } from "@notation/resource";
import { afterEach, expect, it, vi } from "vitest";
import {
  apiGatewayV2Client,
  lambdaClient,
} from "src/resources/utils/aws-clients";

// Simulate a release that bundles the transport. The real Lambda SDK still
// makes the requests, but Notation cannot reach its handler factory.
vi.mock("node:module", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:module")>();
  return {
    ...original,
    createRequire(path: string) {
      if (String(path).includes("blueprints-aws-lambda")) {
        throw new Error("SDK dependency is private");
      }
      if (String(path).includes("client-apigatewayv2")) {
        // The factory can still exist even if the SDK no longer uses it.
        return () => ({ NodeHttpHandler: { create() {} } });
      }
      return original.createRequire(path);
    },
  };
});

afterEach(() => {
  setBeforeChange(async () => {});
  vi.unstubAllEnvs();
});

it.each([
  {
    transport: "missing",
    send: (abortSignal?: AbortSignal) =>
      lambdaClient().deleteFunction(
        { FunctionName: "checkout" },
        { abortSignal },
      ),
  },
  {
    transport: "unused",
    send: (abortSignal?: AbortSignal) =>
      apiGatewayV2Client().deleteApi({ ApiId: "checkout" }, { abortSignal }),
  },
])("$transport SDK handler factory", async ({ send }) => {
  let requests = 0;
  const lease = new AbortController();
  const server = createServer((request, response) => {
    request.resume();
    // STS verifies the signer before the service request under test.
    if (request.headers.authorization?.includes("/sts/aws4_request")) {
      response.end(
        "<GetCallerIdentityResponse><GetCallerIdentityResult><Arn>arn:aws:iam::123456789012:user/test</Arn><Account>123456789012</Account></GetCallerIdentityResult></GetCallerIdentityResponse>",
      );
      return;
    }
    if (++requests === 2) {
      lease.abort();
      response.writeHead(500);
    } else {
      response.writeHead(204);
    }
    response.end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  vi.stubEnv("AWS_ENDPOINT_URL", `http://127.0.0.1:${port}`);
  vi.stubEnv("AWS_MAX_ATTEMPTS", "2");
  vi.stubEnv("AWS_EC2_METADATA_DISABLED", "true");
  vi.stubEnv("AWS_ACCESS_KEY_ID", "test");
  vi.stubEnv("AWS_SECRET_ACCESS_KEY", "test");
  const check = vi.fn(async () => {});
  setBeforeChange(check, () => lease.signal);
  try {
    await send();
    expect(requests).toBe(1);
    await expect(send(AbortSignal.abort())).rejects.toMatchObject({
      name: "AwsCancelledError",
    });
    expect(requests).toBe(1);
    await expect(send(new AbortController().signal)).rejects.toMatchObject({
      name: "AwsCancelledError",
    });
    expect(requests).toBe(2);
    expect(check).toHaveBeenCalledTimes(3);
  } finally {
    server.close();
  }
});
