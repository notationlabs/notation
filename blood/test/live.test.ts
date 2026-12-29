import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { expect, test } from "vitest";
import { cases } from "../live/cases";
import { target } from "../live/targets";
import { Run, Injected } from "../live/run";
import type { Scenario } from "../live/account";
import { cloudflareError } from "./helpers/cloud";
import { Coordinator } from "./helpers/coordinator";
import { Project } from "./helpers/project";
import { StateProxy } from "./helpers/state-proxy";

async function rehearse(
  scenario: Scenario,
  fault?: { afterStep?: number; afterWrite?: number; beforeWrite?: number },
) {
  const prefix = "ne2e-" + randomBytes(6).toString("hex");
  await using project = await Project.create();
  const { cloud } = project;
  const env = project.env();
  env.CURL_BIN = join(import.meta.dirname, "helpers/bin/curl");
  if (scenario === "sqs") {
    env.CLOUDFLARE_ACCOUNT_ID = "unused";
    delete env.CLOUDFLARE_API_TOKEN;
  } else {
    delete env.AWS_REGION;
    delete env.AWS_ACCESS_KEY_ID;
    delete env.AWS_SECRET_ACCESS_KEY;
  }
  if (fault?.afterWrite) env.FAIL_WRITE = String(fault.afterWrite);
  await using coordinator =
    scenario === "coordinator" ? await Coordinator.start() : undefined;
  const state = await coordinator?.createObject(prefix + ":dev");
  const proxy = state && (await StateProxy.start(state.url));
  if (proxy) {
    const name = prefix + "-state";
    env.STATE_HOST = name + ".team.workers.dev";
    env.STATE_PROXY = proxy.url;
    env.STATE_TOKEN = "state-token";
    proxy.serving = () => {
      const version = cloud.workers.get(name)!.version!;
      return {
        id: version.id,
        token: cloud.workerSecrets.get(version.id)!.get("STATE_TOKEN")!,
      };
    };
  }
  const run = new Run(
    scenario,
    prefix,
    project.dir,
    env,
    {
      advance: () => state!.advance(61_000),
      async fetchWorker(name) {
        const version = cloud.workers.get(name)!.version!;
        const worker = new Miniflare(
          convertV4MiniflareOptions({
            host: "127.0.0.1",
            modules: true,
            compatibilityDate: version.compatibility_date,
            script: Buffer.from(
              version.modules[0]!.content_base64,
              "base64",
            ).toString(),
            bindings: Object.fromEntries(cloud.workerSecrets.get(version.id)!),
          }),
        );
        try {
          return await (
            await worker.dispatchFetch("https://example.test")
          ).text();
        } finally {
          await worker.dispose();
        }
      },
    },
    fault?.afterStep,
  );
  let attempts = 0;
  try {
    await run.test(async () => {
      let refused = false;
      cloud.refuse = (request) => {
        if (request.writes && ++attempts >= (fault?.beforeWrite ?? Infinity)) {
          refused = true;
          return scenario === "sqs"
            ? {
                status: 403,
                body: JSON.stringify({
                  __type: "AccessDeniedException",
                  message: "denied",
                }),
              }
            : cloudflareError(403, 10000, "denied");
        }
      };
      try {
        await cases[scenario](run);
      } catch (error) {
        if (refused) throw new Injected("provider refused a change");
        throw error;
      } finally {
        cloud.refuse = undefined;
      }
      if (refused) throw new Injected("provider refused an optional change");
    });
  } finally {
    await proxy?.stop();
    expect(cloud.unknown).toEqual([]);
    expect(cloud.inventory()).toEqual([]);
  }
  const writes = run.read("writes").length;
  return {
    attempts,
    steps: run.steps.length,
    writes,
    created: run.created,
    requests: cloud.requests.length,
    mutations: cloud.writes,
    deletedQueueUrls: cloud.deletedQueueUrls,
  };
}

const scenarios = Object.keys(cases) as Scenario[];
test.each(scenarios)("rehearse %s", { timeout: 120000 }, async (scenario) => {
  const { created, requests, mutations, deletedQueueUrls } =
    await rehearse(scenario);
  const lines = [
    `DRY RUN ${scenario} (${requests} local provider requests, simulated IDs)`,
  ];
  for (const item of created) {
    lines.push(`CREATE ${item.kind} ${item.name} [${item.id}]`);
    if (item.kind === "worker") {
      const count = mutations.filter(
        (call) => call === "POST " + target(item) + "/versions",
      ).length;
      lines.push(`  ${count} versions`);
      if (scenario !== "pipeline") lines.push("  workers.dev route");
      if (scenario === "coordinator") {
        lines.push(
          "  STATE_TOKEN secret, State Durable Object namespace (SQLite), dev deployment",
        );
      }
      if (scenario === "secrets") {
        lines.push("  KEY secret (inherited, then rotated)");
      }
    }
    if (item.kind === "workflow") {
      lines.push("  2 workflow versions, no instances or schedules");
    }
  }
  const urls = mutations
    .filter((call) => call.startsWith("DELETE "))
    .map((call) => call.slice(7));
  for (const url of urls) {
    const item = created.find((item) => target(item) === url)!;
    lines.push(`DELETE ${url} [${item.id}]`);
  }
  if (scenario === "sqs") {
    expect(deletedQueueUrls.toSorted()).toEqual(
      created.map((queue) => queue.id).sort(),
    );
    for (const url of deletedQueueUrls) lines.push("DELETE " + url);
  }
  console.log(lines.join("\n"));
});

test.concurrent.each(scenarios)(
  "clean up %s on every provider refusal, interrupted native write and failed step",
  { tags: ["slow"], timeout: 600_000 },
  async (scenario) => {
    const { attempts, steps, writes } = await rehearse(scenario);
    for (const [point, count] of Object.entries({
      beforeWrite: attempts,
      afterWrite: writes,
      afterStep: steps,
    })) {
      for (let at = 1; at <= count; at++) {
        try {
          await rehearse(scenario, { [point]: at });
        } catch (error) {
          if (error instanceof Injected) continue;
          throw new Error(`${point} ${at} failed`, { cause: error });
        }
        throw new Error(`${point} ${at} was never reached`);
      }
    }
    console.log(scenario, { attempts, steps, writes });
  },
);

test("cleanup reports an unrecorded neighbour and refuses a reused Worker name", async () => {
  await using project = await Project.create();
  const prefix = "ne2e-" + randomBytes(6).toString("hex");
  const run = new Run("secrets", prefix, project.dir, project.env());
  const name = prefix + "-secret";
  const path = "/workers/workers";
  const first = await run.account.cf(path, "POST", { name });
  run.write(
    "created.jsonl",
    JSON.stringify({ kind: "worker", name, id: first.id }),
  );
  await run.account.cf(path + "/" + name, "DELETE");
  await run.account.cf(path, "POST", { name });
  await run.account.cf(path, "POST", { name: prefix + "-other" });
  project.cloud.resetRequests();
  await expect(run.cleanup()).rejects.toThrow(/different ID/);
  expect(project.cloud.writes).toEqual([]);
  expect(await run.account.leftovers("secrets")).toEqual([
    name,
    prefix + "-other",
  ]);
});

test("destroy can fail and the run still removes its resources by ID", async () => {
  await using project = await Project.create();
  const prefix = "ne2e-" + randomBytes(6).toString("hex");
  const run = new Run("pipeline", prefix, project.dir, {
    ...project.env(),
    CURL_BIN: join(import.meta.dirname, "helpers/bin/curl"),
  });
  let refused = false;
  await expect(
    run.test(async () => {
      run.app = `d1 without=tags database=${prefix}-db`;
      await run.deploy("blood");
      project.cloud.refuse = ({ name }) => {
        if (!refused && name.startsWith("DELETE /d1/database/")) {
          refused = true;
          return {
            status: 403,
            body: JSON.stringify({
              success: false,
              errors: [{ code: 10000, message: "denied" }],
            }),
          };
        }
      };
    }),
  ).rejects.toThrow(/destroy/);
  expect(refused).toBe(true);
  expect(project.cloud.inventory()).toEqual([]);
});

test("a truncated receipt leaves earlier IDs available to cleanup", async () => {
  await using project = await Project.create();
  const prefix = "ne2e-" + randomBytes(6).toString("hex");
  const run = new Run("secrets", prefix, project.dir, project.env());
  const name = prefix + "-secret";
  const { id } = await run.account.cf("/workers/workers", "POST", { name });
  run.write(
    "created.jsonl",
    JSON.stringify({ kind: "worker", name, id }) + "\n{",
  );
  await expect(run.cleanup()).rejects.toThrow(/Kept/);
  expect(project.cloud.inventory()).toEqual([]);
});
