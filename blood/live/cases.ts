import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, vi } from "vitest";
import type { Run } from "./run";

const poll = { timeout: 75_000, interval: 1500 };

async function secrets(run: Run) {
  const { account, prefix } = run;
  const name = prefix + "-secret";
  const { subdomain } = await account.cf("/workers/subdomain");
  const url = `https://${name}.${subdomain}.workers.dev`;
  const versions = () => account.cf("/workers/workers/" + name + "/versions");
  const code = (label: string) => `export default {
    async fetch(_,env) {
      const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(env.KEY));
      return new Response("${label} " + Array.from(new Uint8Array(digest), b=>b.toString(16).padStart(2,"0")).join(""));
    }
  }`;
  async function serves(label: string, secret: string) {
    const expected =
      label + " " + createHash("sha256").update(secret).digest("hex");
    async function fetchDigest() {
      if (run.local) return run.local.fetchWorker(name);
      const response = await fetch(url, {
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      return response.ok ? await response.text() : response.status;
    }
    await vi.waitFor(
      async () => expect(await fetchDigest()).toBe(expected),
      poll,
    );
  }
  const first = randomUUID();
  const second = randomUUID();
  run.app = `stateless stateless-worker secret script=${name} owner=${prefix}`;
  run.write("api.mjs", code("v1"));
  await run.deploy("blood", { CANDIDATE: first, DROP_UPLOAD: "1" });
  expect((await versions()).map((v: { id: string }) => v.id)).toEqual([
    run.read("lost-upload"),
  ]);
  await serves("v1", first);
  run.write("api.mjs", code("v2"));
  await run.deploy("typescript");
  await serves("v2", first);
  run.app += " revision=r2";
  await run.deploy("blood", { CANDIDATE: second });
  await serves("v2", second);
  await run.deploy("typescript");
  expect(await versions()).toHaveLength(3);
}

async function pipeline(run: Run) {
  const { account, prefix } = run;
  const flow = "/workflows/" + prefix + "--dev--report";
  run.app = `pipeline database=${prefix}-orders name=${prefix}-jobs`;
  run.write(
    "processor.mjs",
    `import { WorkflowEntrypoint } from "cloudflare:workers";
export class Report extends WorkflowEntrypoint { async run() {} }
export default { async queue() {} };`,
  );
  await run.deploy("blood");
  const db = () =>
    run.created.filter((item) => item.kind === "database").at(-1)!.id;
  const original = db();
  const script = run.created.find((item) => item.kind === "worker")!.name;
  const queue = run.created.find((item) => item.kind === "queue")!.id;
  const consumer = run.created.find((item) => item.kind === "consumer")!.id;
  async function check(batch: number, count: number, flowVersions = count) {
    const path = "/workers/workers/" + script + "/versions";
    const versions = await account.cf(path);
    expect(versions).toHaveLength(count);
    const { bindings } = await account.cf(path + "/" + versions[0].id);
    expect(bindings).toContainEqual(
      expect.objectContaining({
        type: "d1",
        name: "ORDERS",
        database_id: db(),
      }),
    );
    expect(await account.cf(flow)).toMatchObject({
      script_name: script,
      class_name: "Report",
    });
    expect(await account.cf(flow + "/versions")).toHaveLength(
      flowVersions,
    );
    expect(await account.cf(`/queues/${queue}/consumers`)).toMatchObject([
      { consumer_id: consumer, script, settings: { batch_size: batch } },
    ]);
  }
  await check(5, 1);
  await run.settled("typescript");
  run.app += " replicas batch=7";
  await run.deploy("typescript");
  expect(
    (await account.cf("/d1/database/" + original)).read_replication.mode,
  ).toBe("auto");
  await check(7, 1);
  const id = "cloudflare:d1-database:database:orders";
  const denied = await run.start(["plan", "--live", "--replace", id]).done;
  run.checkOutput(denied);
  expect(denied.code).toBe(2);
  expect(denied.stderr).toContain("override-loss-protection");
  // As `wrangler secret put` does, which deploys a new version.
  await account.cf(`/workers/scripts/${script}/secrets`, "PUT", {
    type: "secret_text",
    name: "FROM_DASHBOARD",
    text: randomUUID(),
  });
  const allow = ["--override-loss-protection", id];
  const plan = await run.plan("typescript", "--replace", id, ...allow);
  const hash = plan.find((node) => node.id === id)!.instanceHash;
  expect(hash).toBeTruthy();
  await run.deploy("blood", {}, ["--replace", id + "@" + hash, ...allow]);
  expect(db()).not.toBe(original);
  expect(await account.cf("/d1/database/" + original)).toBeUndefined();
  await check(7, 3, 2);
  // Blood's update keeps the secret, which was never in the code.
  const worker = "/workers/workers/" + script + "/versions";
  const [{ id: latest }] = await account.cf(worker);
  expect((await account.cf(worker + "/" + latest)).bindings).toContainEqual(
    expect.objectContaining({ type: "secret_text", name: "FROM_DASHBOARD" }),
  );
  await run.settled("typescript");
}

async function sqs(run: Run) {
  const { account } = run;
  run.app = "without=mail without=settings without=audit without=photos";
  async function check(fifo: boolean, tries: number) {
    const urls = run.created.filter((q) => q.id.endsWith(".fifo") === fifo);
    expect(urls).toHaveLength(2);
    const [failed, jobs] = urls;
    const attributes = async (QueueUrl: string) =>
      (
        await account.sqs("GetQueueAttributes", {
          QueueUrl,
          AttributeNames: ["All"],
        })
      ).Attributes;
    await vi.waitFor(async () => {
      const target = await attributes(failed!.id);
      const source = await attributes(jobs!.id);
      expect(source.FifoQueue === "true").toBe(fifo);
      expect(target.FifoQueue === "true").toBe(fifo);
      const policy = JSON.parse(source.RedrivePolicy);
      expect(policy.deadLetterTargetArn).toBe(target.QueueArn);
      expect(Number(policy.maxReceiveCount)).toBe(tries);
    }, poll);
  }
  await run.deploy("blood");
  await check(false, 3);
  run.app += " tries=5";
  await run.deploy("typescript");
  await check(false, 5);
  run.app += " fifo";
  await run.deploy("blood");
  await check(true, 5);
  const expected = run.created
    .slice(2)
    .map((q) => q.id)
    .sort();
  await vi.waitFor(
    async () => expect(await account.leftovers("sqs")).toEqual(expected),
    poll,
  );
  await run.settled("typescript");
}

async function coordinator(run: Run) {
  const { prefix, account } = run;
  const name = prefix + "-state";
  const worker = "/workers/workers/" + name;
  const path = worker + "/versions";
  const { subdomain } = await account.cf("/workers/subdomain");
  const url = `https://${name}.${subdomain}.workers.dev`;
  run.app = "managed checkpoint store=" + name;
  run.write("checkpoint.txt", "initial");
  const install = async () => {
    expect(
      JSON.parse(await run.ok(["state", "deploy", "--live", "--json"])),
    ).toEqual({ url });
    run.step("state deploy");
  };
  const version = async () => {
    const [latest] = await account.cf(path);
    return account.cf(path + "/" + latest.id + "?include=modules");
  };
  const namespace = async () =>
    (await account.list("/workers/durable_objects/namespaces", 1000)).find(
      (ns) => ns.script === name && ns.class === "State",
    )?.id;
  await install();
  run.app += " url=" + url;
  const first = await version();
  const ns = await namespace();
  expect(ns).toBeTruthy();
  expect((await account.cf(worker)).subdomain).toMatchObject({
    enabled: true,
    previews_enabled: false,
  });
  await run.deploy("blood");
  await run.settled("typescript");

  // Publish a compatible but byte-different coordinator, with the same
  // namespace and inherited token. Only explicit state deploy should upgrade it.
  const module = first.modules[0];
  const bytes = Buffer.concat([
    Buffer.from(module.content_base64, "base64"),
    Buffer.from("\n// previous build\n"),
  ]);
  const previous = await account.cf(path + "?deploy=true", "POST", {
    main_module: first.main_module,
    modules: [{ ...module, content_base64: bytes.toString("base64") }],
    compatibility_date: first.compatibility_date,
    compatibility_flags: first.compatibility_flags,
    annotations: {
      "workers/message": first.annotations["workers/message"],
      "workers/tag": randomUUID(),
    },
    exports: first.exports,
    bindings: [
      {
        type: "durable_object_namespace",
        name: "STATE_DO",
        class_name: "State",
      },
      { type: "version_metadata", name: "VERSION" },
      { type: "inherit", name: "STATE_TOKEN", version_id: first.id },
    ],
  });
  run.step("compatible coordinator");
  await run.settled("blood");
  expect((await version()).id).toBe(previous.id);
  await install();
  const upgraded = await version();
  expect(upgraded.id).not.toBe(previous.id);
  expect(upgraded.modules[0].content_base64 === module.content_base64).toBe(
    true,
  );
  expect(await namespace()).toBe(ns);
  await install();
  expect(await account.cf(path)).toHaveLength(3);
  await run.settled("typescript");

  run.write("checkpoint.txt", "late");
  await using late = run.start(
    ["deploy", "--live", "--no-compile", "--engine", "blood"],
    { PAUSE_WRITE: "1" },
  );
  try {
    await vi.waitFor(
      () => expect(existsSync(join(run.dir, "paused"))).toBe(true),
      { timeout: 30_000 },
    );
    run.step("paused write");
    if (run.local) {
      await run.local.advance();
    } else {
      await sleep(61_000);
    }
    run.write("checkpoint.txt", "winner");
    await run.deploy("typescript");
  } finally {
    run.write("resume", "");
    await late.done;
  }
  const result = await late.done;
  run.checkOutput(result);
  expect(run.read("late-status")).toBe("409");
  // It stopped before it changed anything.
  expect(result.code).toBe(2);
  expect(result.stderr + result.stdout).toContain("took the lock");
  await run.settled("blood");
}

export const cases = { secrets, pipeline, sqs, coordinator };
