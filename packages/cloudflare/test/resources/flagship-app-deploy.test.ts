import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import {
  createResourceRegistry,
  type ReconcilerEvent,
} from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { FlagshipApp } from "src/resources/flagship";
import {
  runLifecycle,
  testLifecycle,
} from "../../../core/test/resource-lifecycle";
import { example } from "./flagship-app.example";
import { calls, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides what to do with an app
// that already exists before it calls the resource's `create`.

const scope = { app: "shop", stage: "dev" };
const AppName = "checkout";

type App = { id: string; name: string };

let runtime: NodeDurableRuntime;
/** The apps of the fake account, by ID. */
let apps: Map<string, App>;
let ignoreUpdate: boolean;
let lag: boolean;
let staleReads: number;
let nextId: number;
let losePostReply: boolean;
let executions: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  apps = new Map();
  ignoreUpdate = false;
  lag = false;
  staleReads = 0;
  const stale = new Map<string, App>();
  nextId = 0;
  losePostReply = false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) => {
    const id = url.split("/flagship/apps")[1]!.slice(1);
    if (method === "GET" && stale.has(id)) {
      staleReads++;
      const previous = stale.get(id);
      stale.delete(id);
      return ok(previous);
    }
    if (lag && (method === "PUT" || method === "DELETE") && apps.has(id)) {
      stale.set(id, apps.get(id)!);
    }
    if (id && !apps.has(id)) {
      return Response.json(
        { success: false, errors: [{ message: "App not found" }] },
        { status: 404 },
      );
    }
    if (method === "POST" || method === "PUT") {
      const { name } = JSON.parse(body as string);
      const app = { id: id || `app-${++nextId}`, name };
      if (!ignoreUpdate || method === "POST") apps.set(app.id, app);
      if (method === "POST" && losePostReply) {
        losePostReply = false;
        throw new TypeError("lost response");
      }
      return ok(app);
    }
    const app = apps.get(id);
    if (method === "DELETE") apps.delete(id);
    return ok(app);
  });
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(workflowId: "deploy" | "destroy", name = AppName) {
  const { resources } = await collectResourceGraph(
    () => {
      new FlagshipApp("app:checkout", { config: { AppName: name } });
    },
    { scope },
  );
  const events: ReconcilerEvent[] = [];
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([FlagshipApp]),
    emit: (event: ReconcilerEvent) => void events.push(event),
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({
        ...options,
        workflowId,
        params: { approval: "all" },
      }));
  return events.map(({ event }) => event);
}

const writes = () =>
  calls.map(({ method }) => method).filter((method) => method !== "GET");

it("creates the app again after a lost answer, and warns", async () => {
  losePostReply = true;
  await run("deploy").catch(() => undefined);
  const events = await run("deploy");

  expect(events).toContain("reconciler.create.repeated");
  expect(apps.size).toBe(2);
});

it("refuses to move the app to another account", async () => {
  await run("deploy");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "other");

  await expect(run("deploy")).rejects.toThrow(
    "An app can't move to another account",
  );
  expect(writes()).toEqual(["POST"]);
});

describe("the shared lifecycle", () => {
  const prefix = "ne2e-fake";
  const { config, changed, drift } = example(prefix);

  const theirs = { id: "theirs", name: config.AppName };
  beforeEach(() => {
    apps.set(theirs.id, theirs);
  });

  describe("the live example", () => {
    testLifecycle(FlagshipApp, prefix, example);

    afterEach(() => {
      expect(
        calls
          .filter((c) => c.method !== "GET")
          .map((c) => [
            c.method,
            c.url.split("/flagship/apps")[1],
            c.body && JSON.parse(c.body as string).name,
          ]),
      ).toEqual([
        ["POST", "", config.AppName],
        ["PUT", "/app-1", changed.AppName],
        ["PUT", "/app-1", drift.AppName],
        ["PUT", "/app-1", changed.AppName],
        ["DELETE", "/app-1", undefined],
        ["POST", "", changed.AppName],
        ["DELETE", "/app-2", undefined],
      ]);
      expect([...apps.values()]).toEqual([theirs]);
    });
  });

  it("can omit external mutations", async () => {
    await runLifecycle(FlagshipApp, prefix, () => ({
      config,
      changed,
      recreate: false,
    }));
    expect(writes()).toEqual(["POST", "PUT", "DELETE"]);
    expect([...apps.values()]).toEqual([theirs]);
  });

  it("resolves output references and cleans up both prerequisites after a failed update", async () => {
    ignoreUpdate = true;
    await expect(
      runLifecycle(
        FlagshipApp,
        prefix,
        (name) => {
          const first = new FlagshipApp("first", {
            config: { AppName: name + "-first" },
          });
          const second = new FlagshipApp("second", {
            config: { AppName: name + "-second" },
          });
          return {
            config: { AppName: first.outputRef("AppName") },
            changed: { AppName: second.outputRef("AppName") },
          };
        },
        10,
      ),
    ).rejects.toThrow(prefix + "-second");
    expect(writes()).toEqual([
      "POST",
      "POST",
      "POST",
      "PUT",
      "DELETE",
      "DELETE",
      "DELETE",
    ]);
    expect([...apps.values()]).toEqual([theirs]);
  });

  it("refuses a prerequisite found in the account before deploying the subject", async () => {
    await expect(
      runLifecycle(
        FlagshipApp,
        prefix,
        (name) => {
          const existing = new FlagshipApp("existing", {
            config: { AppName: name },
          });
          Object.assign(existing, { find: async () => ({ AppId: theirs.id }) });
          return {
            config: { AppName: existing.outputRef("AppName") },
            changed,
          };
        },
        10,
      ),
    ).rejects.toThrow("Refusing to adopt test dependency");
    expect(writes()).toEqual([]);
    expect([...apps.values()]).toEqual([theirs]);
  });

  it("waits for stale reads after writes, external deletion and destroy", async () => {
    lag = true;
    await runLifecycle(FlagshipApp, prefix, example, 2_000);
    expect(staleReads).toBe(5);
    expect([...apps.values()]).toEqual([theirs]);
  });

  it("detects an ignored update and still destroys its own app", async () => {
    ignoreUpdate = true;
    await expect(
      runLifecycle(FlagshipApp, prefix, example, 10),
    ).rejects.toThrow(changed.AppName);
    expect([...apps.values()]).toEqual([theirs]);
  });
});
