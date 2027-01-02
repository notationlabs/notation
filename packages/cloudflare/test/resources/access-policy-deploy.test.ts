import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import {
  createResourceRegistry,
  type ReconcilerEvent,
} from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import { AccessPolicy } from "src/resources/access";
import { calls, fail, mockFetch, ok } from "../mock-api";

// These tests run whole deploys, because deploy decides what to do with a
// policy that already exists before it calls the resource's `create`.

const scope = { app: "shop", stage: "dev" };
const PolicyName = "Staff";

type Policy = { id: string; name: string; [member: string]: unknown };

let runtime: NodeDurableRuntime;
/** The policies of the fake account, by ID. */
let policies: Map<string, Policy>;
let losePostReply: boolean;
let executions: number;

beforeEach(() => {
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  policies = new Map();
  losePostReply = false;
  executions = 0;
  calls.length = 0;

  mockFetch(({ method, url, body }) => {
    const id = url.split("/access/policies")[1]!.slice(1);
    if (id && !policies.has(id)) {
      return fail(404, 12135, "access.api.error.not_found");
    }
    if (method === "POST" || method === "PUT") {
      const policy = {
        id: id || `policy-${policies.size + 1}`,
        exclude: [],
        require: [],
        ...JSON.parse(body as string),
      };
      policies.set(policy.id, policy);
      if (method === "POST" && losePostReply) {
        losePostReply = false;
        throw new TypeError("lost response");
      }
      return ok(policy);
    }
    const policy = policies.get(id);
    if (method === "DELETE") policies.delete(id);
    return ok(policy);
  });
});

afterEach(() => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function run(workflowId: "deploy" | "destroy", config: object = {}) {
  const { resources } = await collectResourceGraph(
    () => {
      new AccessPolicy("policy:staff", {
        config: {
          PolicyName,
          Decision: "allow",
          Include: [{ email_domain: { domain: "Example.com" } }],
          ...config,
        },
      });
    },
    { scope },
  );
  const events: ReconcilerEvent[] = [];
  const options = {
    runtime,
    resources,
    registry: createResourceRegistry([AccessPolicy]),
    emit: (event: ReconcilerEvent) => void events.push(event),
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({ ...options, workflowId }));
  return events.map(({ event }) => event);
}

const writes = () =>
  calls.map(({ method }) => method).filter((method) => method !== "GET");

const theirs: Policy = {
  id: "theirs",
  name: PolicyName,
  decision: "deny",
  include: [{ everyone: {} }],
};

it("creates a policy, changes nothing on the next deploy, updates it and deletes it", async () => {
  await run("deploy");
  await run("deploy");
  expect(writes()).toEqual(["POST"]);

  await run("deploy", { Decision: "deny" });
  expect(writes()).toEqual(["POST", "PUT"]);
  expect(policies.get("policy-1")).toMatchObject({ decision: "deny" });

  await run("destroy");
  expect(policies.size).toBe(0);
});

it("doesn't take over a policy with the same name", async () => {
  policies.set(theirs.id, theirs);

  await run("deploy");
  expect(policies.size).toBe(2);
  expect(policies.get("theirs")).toEqual(theirs);

  await run("destroy");
  expect([...policies.values()]).toEqual([theirs]);
});

it("doesn't remove a session duration and connection rules that were set outside notation", async () => {
  await run("deploy");
  Object.assign(policies.get("policy-1")!, {
    session_duration: "720h",
    connection_rules: { ssh: { usernames: ["root"] } },
  });

  await run("deploy");
  await expect(run("deploy", { Decision: "deny" })).rejects.toThrow(
    "your code doesn't have: SessionDuration, ConnectionRules.ssh.usernames",
  );
  expect(writes()).toEqual(["POST"]);
});

it("creates the policy again after a lost answer, and warns", async () => {
  losePostReply = true;
  await run("deploy").catch(() => undefined);
  const events = await run("deploy");

  expect(events).toContain("reconciler.create.repeated");
  expect(policies.size).toBe(2);
});

it("refuses to move the policy to another account", async () => {
  await run("deploy");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "other");

  await expect(run("deploy")).rejects.toThrow(
    "A policy can't move to another account.",
  );
  expect(writes()).toEqual(["POST"]);
});
