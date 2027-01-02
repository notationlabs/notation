import crypto from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { setConfigFile } from "@notation/core";
import { decideDriftAction } from "@notation/reconciler";
import {
  WorkerScript,
  type ScriptObservability,
  type TailConsumer,
} from "src/resources/workers/worker-script";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import {
  accountId,
  api,
  describeE2e,
  poll,
  runPrefix,
  useProject,
  versionIds,
} from "../e2e";
import { example } from "./worker-script.example";

// Long enough that deploy cuts the generated name to the 54 character limit.
const id = "scriptworkerwithanidlongerthanthenamelimit";

// A Worker that binds itself. "/self" calls the Worker through the binding.
const workerModule = (reply: string) => `
  import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";

  export const worker = $worker({
    id: "${id}",
    compatibilityDate: "2026-10-12",
    bindings: () => ({ SELF: worker }),
  });

  export default {
    async fetch(request, env) {
      const url = new URL(request.url);
      if (url.pathname === "/self") {
        return new Response("self: " + (await (await env.SELF.fetch(new URL("/", url))).text()));
      }
      return new Response("${reply}");
    },
  } satisfies WorkerHandler<typeof worker>;
`;

const workerWithSecret = (reply: string) => `
  import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";

  export const worker = $worker({ id: "secrets", compatibilityDate: "2026-10-12" });

  export default {
    async fetch(_request, env) {
      const value = (env as { FROM_DASHBOARD?: string }).FROM_DASHBOARD;
      return new Response("${reply}: " + (value ?? "no secret"));
    },
  } satisfies WorkerHandler<typeof worker>;
`;

describeE2e("WorkerScript with a secret from the dashboard", () => {
  const project = useProject({ stage: "secrets" });

  it("keeps the secret when deploy updates the code", async () => {
    project.write("runtime/worker.ts", workerWithSecret("v1"));
    await project.notation("deploy");
    const [name] = await project.workerNames();
    // `wrangler secret put` makes the same call.
    const added = await api("PUT", `/workers/scripts/${name}/secrets`, {
      type: "secret_text",
      name: "FROM_DASHBOARD",
      text: "hunter2",
    });
    expect(added).toMatchObject({ success: true });

    project.write("runtime/worker.ts", workerWithSecret("v2"));
    await project.notation("deploy");

    expect(
      await poll(`${project.url(name!)}/`, {
        done: ({ body }) => body?.startsWith("v2") ?? false,
      }),
    ).toMatchObject({ body: "v2: hunter2" });
  });
});

describeE2e("WorkerScript", () => {
  // The shared test deploys to the stage "e2e".
  const project = useProject({ stage: "cli" });
  let name: string;

  testLifecycle(WorkerScript, runPrefix, example);

  it("creates a Worker whose generated name is cut to 54 characters", async () => {
    project.write("runtime/worker.ts", workerModule("v1"));
    await project.notation("deploy");

    const names = await project.workerNames();
    expect(names).toHaveLength(1);
    name = names[0]!;
    expect(name).toMatch(
      new RegExp(`^${project.scope}scriptworker[a-z]+-[0-9a-f]{8}$`),
    );
    expect(name).toHaveLength(54);
    expect(await poll(`${project.url(name)}/`)).toMatchObject({
      ok: true,
      body: "v1",
    });
  });

  it("creates a Worker that binds itself in one upload", async () => {
    expect(await versionIds(name)).toHaveLength(1);
    expect(await poll(`${project.url(name)}/self`)).toMatchObject({
      ok: true,
      body: "self: v1",
    });
  });

  it("uploads a new version of the Worker, under the same name, when its code changes", async () => {
    project.write("runtime/worker.ts", workerModule("v2"));
    await project.notation("deploy");

    expect(await project.workerNames()).toEqual([name]);
    expect(await versionIds(name)).toHaveLength(2);
    expect(
      await poll(`${project.url(name)}/`, {
        done: (fetched) => fetched.body === "v2",
      }),
    ).toMatchObject({ ok: true, body: "v2" });
  });
});

// A Worker with no log options.
const plainModule = `
  import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";

  export const plain = $worker({
    id: "plain",
    compatibilityDate: "2026-10-12",
    url: false,
  });

  export default {
    async fetch() {
      return new Response("plain");
    },
  } satisfies WorkerHandler<typeof plain>;
`;

// A Tail Worker.
const sinkModule = `
  import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";

  export const sink = $worker({
    id: "sink",
    compatibilityDate: "2026-10-12",
    url: false,
  });

  export default {
    async tail(events) {
      console.log(events.length);
    },
  } satisfies WorkerHandler<typeof sink>;
`;

// A Worker that sends its logs to Workers Logs and the Tail Worker.
const producerModule = `
  import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
  import { sink } from "./sink";

  export const producer = $worker({
    id: "producer",
    compatibilityDate: "2026-10-12",
    url: false,
    observability: { enabled: true, headSamplingRate: 0.1 },
    tailConsumers: () => [sink],
  });

  export default {
    async fetch() {
      return new Response("producer");
    },
  } satisfies WorkerHandler<typeof producer>;
`;

// A Worker that sends its logs to Logpush.
const pushedModule = `
  import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";

  export const pushed = $worker({
    id: "pushed",
    compatibilityDate: "2026-10-12",
    url: false,
    logpush: true,
  });

  export default {
    async fetch() {
      return new Response("pushed");
    },
  } satisfies WorkerHandler<typeof pushed>;
`;

const script = new WorkerScript("worker:logs", {
  config: { CompatibilityDate: "2026-10-12" },
  dependencies: {} as any,
});

describeE2e("WorkerScript log settings", () => {
  const project = useProject({ stage: "logs" });

  const nameOf = async (id: string) => {
    const name = (await project.workerNames()).find((found) =>
      found.startsWith(`${project.scope}${id}-`),
    );
    expect(name).toBeDefined();
    return name!;
  };

  // Reads the Worker with the log params that `$worker` gives it, and
  // returns the read and the drift decision.
  // A read straight after a change of the log settings can still show them
  // as they were, as one run saw for Logpush, so the tests poll the read.
  const settled = { timeout: 40_000, interval: 1_000 };

  const readLogs = async (
    name: string,
    logs: {
      Observability: ScriptObservability;
      Logpush: boolean;
      TailConsumers: TailConsumer[];
    },
  ) => {
    const params = { AccountId: accountId, ScriptName: name, ...logs };
    const read = await script.read!(
      { AccountId: accountId, ScriptName: name },
      undefined,
      params as any,
    );
    const action = decideDriftAction({
      resource: script,
      params,
      driftRead: { kind: "present", output: read, invalidFields: [] },
    });
    return { read, action };
  };

  it("turns each log setting off for a Worker with no log options", async () => {
    project.write("runtime/plain.ts", plainModule);
    await project.notation("deploy");

    const off = {
      Observability: { enabled: false } as const,
      Logpush: false,
      TailConsumers: [],
    };
    await expect
      .poll(async () => readLogs(await nameOf("plain"), off), settled)
      .toMatchObject({ read: off, action: { decision: "noop" } });
  });

  it("reads Workers Logs and a tail consumer as they were deployed, with no drift", async () => {
    project.write("runtime/sink.ts", sinkModule);
    project.write("runtime/producer.ts", producerModule);
    await project.notation("deploy");

    const logs = {
      Observability: { enabled: true, head_sampling_rate: 0.1 } as const,
      Logpush: false,
      TailConsumers: [{ service: await nameOf("sink") }],
    };
    await expect
      .poll(async () => readLogs(await nameOf("producer"), logs), settled)
      .toMatchObject({ read: logs, action: { decision: "noop" } });
  });

  it("shows Workers Logs turned on outside notation as drift, and deploy turns it off", async () => {
    project.write("runtime/plain.ts", plainModule);
    await project.notation("deploy");
    const name = await nameOf("plain");

    const patched = await api("PATCH", `/workers/workers/${name}`, {
      observability: { enabled: true },
    });
    expect(patched.errors).toEqual([]);

    const off = {
      Observability: { enabled: false } as const,
      Logpush: false,
      TailConsumers: [],
    };
    await expect
      .poll(() => readLogs(name, off), settled)
      .toMatchObject({
        read: { Observability: { enabled: true } },
        action: { decision: "drift-update" },
      });

    await project.notation("deploy");
    await expect
      .poll(() => readLogs(name, off), settled)
      .toMatchObject({ read: off, action: { decision: "noop" } });
  });

  // Cloudflare refuses Logpush with error 10023 on the Workers Free plan.
  it(
    "reads Logpush as it was deployed, with no drift",
    { tags: ["paid"] },
    async () => {
      project.write("runtime/pushed.ts", pushedModule);
      await project.notation("deploy");

      const logs = {
        Observability: { enabled: false } as const,
        Logpush: true,
        TailConsumers: [],
      };
      await expect
        .poll(async () => readLogs(await nameOf("pushed"), logs), settled)
        .toMatchObject({ read: logs, action: { decision: "noop" } });
    },
  );
});

describeE2e("WorkerScript over a Worker that deploy didn't create", () => {
  const taken = `${runPrefix}-taken`;

  it("refuses to take the Worker over, and leaves it as it was", async () => {
    const created = await api("POST", "/workers/workers", { name: taken });
    expect(created.errors).toEqual([]);
    const root = mkdtempSync(path.join(os.tmpdir(), "notation-cf-taken-"));
    try {
      writeFileSync(path.join(root, "notation.config.ts"), "export default {}");
      setConfigFile(path.join(root, "notation.config.ts"));
      const code = "export default { fetch: () => new Response('notation') };";
      mkdirSync(path.join(root, "dist"));
      writeFileSync(path.join(root, "dist/index.mjs"), code);

      await expect(
        script.create({
          AccountId: accountId,
          ScriptName: taken,
          MainModule: "index.mjs",
          CodeFilePath: "dist/index.mjs",
          CodeSha256: crypto.createHash("sha256").update(code).digest("base64"),
          CompatibilityDate: "2026-10-12",
          Logpush: true,
        }),
      ).rejects.toThrow(
        `A Worker named ${taken} already exists in the Cloudflare account ${accountId}, and this deployment did not create it.`,
      );

      const versions = await api("GET", `/workers/workers/${taken}/versions`);
      expect(versions.result).toEqual([]);
      const worker = await api("GET", `/workers/workers/${taken}`);
      expect(worker.result).toMatchObject({ logpush: false });
    } finally {
      setConfigFile(undefined);
      rmSync(root, { recursive: true, force: true });
      const deleted = await api("DELETE", `/workers/workers/${taken}`);
      expect(deleted.errors).toEqual([]);
    }
  });
});
