import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { sources } from "@notation/std/resources";
import { AccessIdentityProvider } from "src/resources/access/access-identity-provider";
import { mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because the engine decides when an update
// receives the value of a credential.

const scope = { app: "shop", stage: "dev" };

let runtime: NodeDurableRuntime;
let live: any;
let writes: [method: string, name: string, config: object][];
let executions: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
  vi.stubEnv("GOOGLE_SECRET", "s3cret");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  writes = [];
  executions = 0;
  mockFetch(({ method, body }) => {
    if (method === "POST" || method === "PUT") {
      live = { id: "idp-1", ...JSON.parse(body as string) };
      writes.push([method, live.name, live.config]);
    }
    return ok(live);
  });
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

type Options = { name?: string; version?: string; secret?: unknown };

async function deploy({ name = "Google", version = "1", ...rest }: Options) {
  const { resources } = await collectResourceGraph(
    () => {
      const secret = new sources.Env("secret", {
        config: { key: "GOOGLE_SECRET", version },
      });
      const ClientSecret =
        "secret" in rest ? rest.secret : secret.credentials.value;
      new AccessIdentityProvider("google", {
        config: {
          IdentityProviderName: name,
          Type: "google",
          Config: { client_id: "client" },
          ...(ClientSecret !== undefined && {
            ClientSecret: ClientSecret as any,
          }),
        },
      });
    },
    { scope },
  );
  await runHoldingDeployment({
    workflowId: "deploy",
    runtime,
    resources,
    registry: createResourceRegistry([AccessIdentityProvider]),
    emit: () => {},
    executionId: `deploy-${++executions}`,
  });
}

const config = { client_id: "client", client_secret: "s3cret" };

it("sends the secret, and then finds no change", async () => {
  await deploy({});
  await deploy({});
  expect(writes).toEqual([["POST", "Google", config]]);
});

it("renames a provider only with the value of its secret", async () => {
  await deploy({});
  await expect(deploy({ name: "Staff" })).rejects.toThrow("set `version`");
  expect(writes).toHaveLength(1);
  await deploy({ name: "Staff", version: "2" });
  expect(writes.slice(1)).toEqual([["PUT", "Staff", config]]);
});

it("takes back a change that it refused", async () => {
  await deploy({});
  await expect(deploy({ name: "Staff" })).rejects.toThrow("set `version`");
  await deploy({});
  expect(writes).toHaveLength(1);
});

it("sends the secret when it repairs a provider", async () => {
  await deploy({});
  live.name = "Changed by hand";
  await deploy({});
  await deploy({});
  expect(writes.slice(1)).toEqual([["PUT", "Google", config]]);
});

it("doesn't remove the secret", async () => {
  await deploy({});
  await expect(deploy({ secret: undefined })).rejects.toThrow(
    "ClientSecret can't be removed",
  );
  expect(writes).toHaveLength(1);
});

it("refuses a secret in plain text", async () => {
  await expect(deploy({ secret: "s3cret" })).rejects.toThrow(
    "must be a credential",
  );
  expect(writes).toEqual([]);
});

it("adds a secret, and updates a provider without one", async () => {
  await deploy({ secret: undefined });
  await deploy({ secret: undefined, name: "Staff" });
  await deploy({ name: "Staff" });
  expect(writes).toEqual([
    ["POST", "Google", { client_id: "client" }],
    ["PUT", "Staff", { client_id: "client" }],
    ["PUT", "Staff", config],
  ]);
});
