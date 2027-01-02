import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import { createResourceRegistry } from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { TunnelConfiguration } from "src/resources/tunnels/tunnel-configuration";
import { mockFetch, ok } from "../mock-api";

const scope = { app: "shop", stage: "dev" };
const Ingress = [{ service: "http://localhost:8000" }];

let directory: string;
let runtime: NodeDurableRuntime;
let live: any;
let puts: number;
let executions: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
  directory = mkdtempSync(join(tmpdir(), "tunnel-configuration-"));
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: join(directory, "state.db"),
  });
  live = null;
  puts = 0;
  executions = 0;
  mockFetch(({ method, url, body }) => {
    if (!url.includes("/configurations")) {
      return ok({ id: "t1", remote_config: true, deleted_at: null });
    }
    if (method === "PUT") {
      live = JSON.parse(body as string).config;
      puts++;
    }
    return ok({ tunnel_id: "t1", config: live });
  });
});

afterEach(() => {
  runtime.close();
  rmSync(directory, { recursive: true });
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function deploy() {
  const { resources } = await collectResourceGraph(
    () => {
      new TunnelConfiguration("hostnames", {
        config: { TunnelId: "t1", Ingress },
      });
    },
    { scope },
  );
  await runHoldingDeployment({
    workflowId: "deploy",
    runtime,
    resources,
    registry: createResourceRegistry([TunnelConfiguration]),
    emit: () => {},
    executionId: `deploy-${++executions}`,
  });
}

// The database keeps recent writes in a second file.
const saved = () =>
  readdirSync(directory)
    .map((file) => readFileSync(join(directory, file), "latin1"))
    .join("");

it("repairs a service with a password, and doesn't save the password", async () => {
  await deploy();
  live.ingress[0].service = "http://me:s3cret@changed:8000";
  await deploy();
  expect(puts).toBe(2);
  expect(live.ingress).toEqual(Ingress);
  expect(saved()).toContain("hidden@changed");
  expect(saved()).not.toContain("s3cret");
});
