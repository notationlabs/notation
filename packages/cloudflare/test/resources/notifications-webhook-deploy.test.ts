import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { sources } from "@notation/std/resources";
import { NotificationsWebhook } from "src/resources/notifications";
import { mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because the engine decides which credentials
// an update receives.

const scope = { app: "shop", stage: "dev" };

type Header = { name: string; value?: string; secret?: boolean };
type HeaderParams = Record<"Headers" | "SecretHeaders", Record<string, any>>;

let runtime: NodeDurableRuntime;
/** The headers of the fake webhook, with the values that Cloudflare hides. */
let stored: Header[];
/** The headers of each update. */
let updates: (Header[] | undefined)[];
let executions: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
  vi.stubEnv("ALERTS_TOKEN", "s3cret");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  stored = [];
  updates = [];
  executions = 0;

  let name: string;
  mockFetch(({ method, body }) => {
    if (method === "POST" || method === "PUT") {
      const request = JSON.parse(body as string);
      name = request.name;
      if (method === "PUT") updates.push(request.headers);
      stored = request.headers ?? stored;
    }
    return ok({
      id: "webhook-1",
      name,
      type: "generic",
      headers: stored.map(({ value, ...header }) =>
        header.secret ? header : { ...header, value },
      ),
    });
  });
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

/** Deploys a webhook whose headers take a credential with a fixed version. */
async function deploy(
  headers: (token: any) => Partial<HeaderParams>,
  options: { driftDetection?: boolean } = {},
) {
  const { resources } = await collectResourceGraph(
    () => {
      const token = new sources.Env("token", {
        config: { key: "ALERTS_TOKEN", version: "1" },
      });
      new NotificationsWebhook("webhook:alerts", {
        config: {
          WebhookName: "alerts",
          Url: "https://alerts.example.com",
          ...headers(token.credentials.value),
        },
      });
    },
    { scope },
  );
  await runHoldingDeployment({
    workflowId: "deploy",
    runtime,
    resources,
    registry: createResourceRegistry([NotificationsWebhook]),
    params: options,
    emit: () => {},
    executionId: `deploy-${++executions}`,
  });
}

const secret = (name: string) => ({ name, value: "s3cret", secret: true });

it("sends the value of a renamed secret header", async () => {
  await deploy((token) => ({ SecretHeaders: { "X-Old": token } }));
  await deploy((token) => ({ SecretHeaders: { "X-New": token } }));
  expect(updates).toEqual([[secret("X-New")]]);
});

it("sends the value of a secret header that is added before another", async () => {
  await deploy((token) => ({ SecretHeaders: { "X-Old": token } }));
  await deploy((token) => ({
    SecretHeaders: { "X-New": token, "X-Old": token },
  }));
  expect(updates).toEqual([[secret("X-New"), { name: "X-Old", secret: true }]]);
});

it("sends the value of a header that becomes secret", async () => {
  await deploy((token) => ({ Headers: { "X-Old": token } }));
  await deploy((token) => ({ SecretHeaders: { "X-Old": token } }));
  expect(updates).toEqual([[secret("X-Old")]]);
});

it("restores a removed secret header with its value", async () => {
  const headers = (token: any) => ({
    SecretHeaders: { "X-Old": token, "X-B": token },
  });
  await deploy(headers);
  await deploy(headers);
  expect(updates).toEqual([]);

  stored = stored.filter(({ name }) => name !== "X-Old");
  await deploy(headers);
  expect(updates).toHaveLength(1);
  expect(updates[0]).toHaveLength(2);
  expect(updates[0]).toEqual(
    expect.arrayContaining([secret("X-Old"), { name: "X-B", secret: true }]),
  );
});

it("refuses an update without the value of a header that Cloudflare lost, without drift detection", async () => {
  await deploy((token) => ({ SecretHeaders: { "X-Old": token } }));
  stored = [];
  await expect(
    deploy(
      (token) => ({
        Headers: { "X-Stage": "dev" },
        SecretHeaders: { "X-Old": token },
      }),
      { driftDetection: false },
    ),
  ).rejects.toThrow("Cloudflare no longer has the secret header X-Old");
  expect(updates).toEqual([]);

  await deploy(() => ({ Headers: { "X-Stage": "dev" } }));
  await deploy((token) => ({
    Headers: { "X-Stage": "dev" },
    SecretHeaders: { "X-Old": token },
  }));
  expect(updates.at(-1)).toEqual([
    { name: "X-Stage", value: "dev" },
    secret("X-Old"),
  ]);
});

it("sends the value of a secret header that Cloudflare lost along with another change", async () => {
  await deploy((token) => ({ SecretHeaders: { "X-Old": token } }));
  stored = [];
  await deploy((token) => ({
    Headers: { "X-Stage": "dev" },
    SecretHeaders: { "X-Old": token },
  }));
  expect(updates).toEqual([
    [{ name: "X-Stage", value: "dev" }, secret("X-Old")],
  ]);
});

it("refuses an update of a credential in Headers", async () => {
  await deploy((token) => ({ Headers: { "X-Old": token } }));
  await expect(
    deploy((token) => ({ Headers: { "X-Old": token, "X-Stage": "dev" } })),
  ).rejects.toThrow("Move it from Headers to SecretHeaders");
  expect(updates).toEqual([]);
});
