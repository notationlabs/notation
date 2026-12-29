import { describe, expect, test } from "vitest";
import {
  engines,
  expectSettled,
  forEach,
  recordedInventory,
  using,
  type Engine,
} from "./helpers/checks";
import type { CloudCut, CloudRequest } from "./helpers/cloud";
import { Coordinator } from "./helpers/coordinator";
import { deliver, StateProxy } from "./helpers/state-proxy";
import { Project, type Result } from "./helpers/project";

type Scenario = {
  name: string;
  /** The deployment that is there before. */
  from: string | undefined;
  command: "deploy" | "destroy";
  app: string;
};

const scenarios: Scenario[] = [
  { name: "the first deploy", from: undefined, command: "deploy", app: "" },
  {
    // Updates, replaces in both orders, a create and two deletes.
    name: "a deploy that changes everything",
    from: "without=limit",
    command: "deploy",
    app: "fifo visibility=60 key=welcome title=renamed without=mail without=audit",
  },
  { name: "a destroy", from: "", command: "destroy", app: "" },
];

type Cut = CloudCut | { record: number; effect: "lost" | "kept" };

type Runs = {
  /** The engine of the run that is killed, and of the one after it. */
  first: Engine;
  second: Engine;
  concurrency: string;
};

/**
 * An account can already have a namespace or a queue with the name that the
 * app wants. Deploy can't tell it from one that a killed deploy made, so it
 * refuses, and the docs ask the user to delete it.
 */
function deleteStrays(
  { cloud, records }: Project,
  { stdout, stderr }: Pick<Result, "stdout" | "stderr">,
): void {
  // TypeScript quotes the namespace title inside a JSON event.
  const errors = stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line).errorMessage);
  const message = [stderr, ...errors].join("\n");
  const known = recordedInventory(
    records().filter((record) => record.lastOperation !== "creating"),
  );
  const removed = [];
  for (const [id, { title }] of cloud.namespaces) {
    if (known.includes(`namespace ${id}`)) continue;
    if (!message.includes(`KV namespace titled ${JSON.stringify(title)}.`)) {
      continue;
    }
    cloud.namespaces.delete(id);
    removed.push(title);
  }
  for (const [id, { queue_name }] of cloud.queues) {
    if (known.includes(`queue ${id}`)) continue;
    if (!message.includes(`queue named ${queue_name}.`)) continue;
    cloud.queues.delete(id);
    removed.push(queue_name);
  }
  expect(removed, message).not.toEqual([]);
}

const conflict = 'The account already has a KV namespace titled "taken".';
test.each([
  { stderr: conflict, stdout: "" },
  { stderr: "", stdout: JSON.stringify({ errorMessage: conflict }) },
])("manual cleanup leaves an unreported resource visible", async (result) => {
  await using project = await deployed("");
  project.cloud.queues.set("extra", { queue_name: "unreported", settings: {} });
  project.cloud.namespaces.set("collision", {
    title: "taken",
    keys: new Map(),
  });
  deleteStrays(project, result);
  expect(project.cloud.namespaces.has("collision")).toBe(false);
  expect(project.cloud.queues.has("extra")).toBe(true);
});

function traceRestart(project: Project) {
  const { cloud } = project;
  const events: string[] = [];
  let previous = cloud.inventory();
  cloud.trace = (index, event) => {
    const current = cloud.inventory();
    const changes = [
      ...current.filter((id) => !previous.includes(id)).map((id) => "+" + id),
      ...previous.filter((id) => !current.includes(id)).map((id) => "-" + id),
    ];
    events.push(
      [`${index + 1} ${cloud.requests[index]!.name}`, event, ...changes].join(
        " ",
      ),
    );
    previous = current;
  };

  return {
    events,
    snapshot(phase: string) {
      const records = project.records();
      const known = recordedInventory(
        records.filter((r) => r.lastOperation !== "creating"),
      );
      const inventory = cloud.inventory();
      const extra = inventory.filter((id) => !known.includes(id));
      const missing = known.filter((id) => !inventory.includes(id));
      const operations = records.map((r) => [
        r.id,
        r.lastOperation,
        r.needsRead,
      ]);
      const queues = [...cloud.queues].map(([id, q]) => [id, q.queue_name]);
      events.push(
        phase + " " + JSON.stringify({ extra, missing, operations, queues }),
      );
    },
  };
}

async function killAndRunAgain(
  before: Project,
  { command, app }: Scenario,
  cut: Cut,
  { first, second, concurrency }: Runs,
): Promise<void> {
  await using project = await before.clone();
  const { cloud, shared } = project;
  const args = [command, "--live"];
  if (command === "deploy") args.push("--no-compile");

  const { events, snapshot } = traceRestart(project);
  const kill = () => running.signal("SIGKILL");
  const pending: Promise<void>[] = [];
  const proxy = shared && (await StateProxy.start(shared.object.url));
  if ("record" in cut) {
    let index = 0;
    proxy!.route = async (write, source) => {
      if (write.changesRecord && index++ === cut.record) {
        if (cut.effect === "kept") await write.send();
        events.push(`cut ${write.name} ${write.result ?? "before commit"}`);
        kill();
      } else {
        const sent = deliver(write, source);
        if (first === "blood") pending.push(sent);
        await sent;
      }
    };
  } else {
    cloud.intercept({ ...cut, then: kill });
  }
  const running = project.start(
    [...args, ...using(first), "--concurrency", concurrency],
    { app, proxy },
  );
  try {
    const killed = await running.done.finally(() => proxy?.stop());
    // A curl started before the kill can renew the lock with its write.
    await Promise.all(pending);
    expect(killed.code, "exit code of the killed run").toBeNull();
    snapshot("after kill");
    if (shared) {
      await shared.object.advance(61_000);
    } else {
      project.expireLease();
    }

    const again = () => project.run([...args, ...using(second)], { app });
    let result = await again();
    if (
      result.code === 1 &&
      /already has a|already exists/.test(result.stdout + result.stderr)
    ) {
      // A concurrent create can have finished before the interrupted call.
      if (first === "blood" && concurrency === "1") {
        expect(cut.effect).toBe("kept");
      }
      snapshot("before manual cleanup");
      deleteStrays(project, result);
      snapshot("after manual cleanup");
      result = await again();
    }
    expect(result.code, result.stderr + result.stdout).toBe(0);
    if (command === "destroy") {
      expect(cloud.inventory()).toEqual([]);
      expect(project.records()).toEqual([]);
      expect(project.holder()).toBeNull();
    } else {
      await expectSettled(project, app, [second]);
    }
  } catch (error) {
    snapshot("failure");
    throw new Error([String(error), ...events].join("\n"), { cause: error });
  }
}

async function deployed(app: string | undefined): Promise<Project> {
  const project = await Project.create();
  if (app !== undefined) await project.deploy(app);
  return project;
}

/** Kills a run at each call that `choose` returns a cut for. */
async function killAtCalls(
  scenario: Scenario,
  runs: Runs,
  choose: (requests: CloudRequest[]) => CloudCut[],
): Promise<void> {
  await using before = await deployed(scenario.from);
  await using whole = await before.clone();
  await whole[scenario.command](
    scenario.app,
    ...using(runs.first),
    ...["--concurrency", runs.concurrency],
  );
  const { requests } = whole.cloud;
  const cuts = choose(requests);
  expect(cuts.length).toBeGreaterThan(3);
  await forEach(
    cuts,
    ({ at, effect, writesOnly }) =>
      `${writesOnly ? "write" : "call"} ${at + 1}, ${effect}`,
    (cut) => killAndRunAgain(before, scenario, cut, runs),
  );
}

// Reads and writes can arrive in a different order on the next run.
function atWrites(...effects: CloudCut["effect"][]) {
  return (requests: CloudRequest[]) =>
    requests
      .filter((r) => r.writes)
      .flatMap((_, at) =>
        effects.map((effect) => ({ at, effect, writesOnly: true })),
      );
}

const aroundWrites = atWrites("lost", "kept");
const afterWrites = atWrites("kept");

/** At the first read after a change, when the state has only a part of it. */
const beforeReads = (requests: CloudRequest[]) =>
  requests.flatMap(({ writes }, at): CloudCut[] =>
    !writes && requests[at - 1]?.writes ? [{ at, effect: "lost" }] : [],
  );

const [create, change, destroy] = scenarios as [Scenario, Scenario, Scenario];
const native: Runs = { first: "blood", second: "blood", concurrency: "1" };
const parallel: Runs = { ...native, concurrency: "10" };
const toTypescript: Runs = { ...native, second: "typescript" };
const toBlood: Runs = { ...native, first: "typescript" };
const slow = { timeout: 300_000, tags: ["slow"] };

describe("killed at a call to the cloud, then run again", () => {
  test("the first deploy, with several calls at once", () =>
    killAtCalls(create, parallel, afterWrites));
  test("a deploy that changes everything", () =>
    killAtCalls(change, native, aroundWrites));
  test("a destroy", () => killAtCalls(destroy, native, aroundWrites));
  test("the TypeScript engine finishes what the native engine started", () =>
    killAtCalls(change, toTypescript, afterWrites));
  test("the native engine finishes what the TypeScript engine started", () =>
    killAtCalls(change, toBlood, afterWrites));

  test.each(
    engines.flatMap((first) => engines.map((second) => ({ first, second }))),
  )(
    "the first parallel $first deploy, around every cloud write and reply, retry with $second",
    slow,
    ({ first, second }) =>
      killAtCalls(
        create,
        { ...parallel, first, second },
        atWrites("lost", "kept", "answered"),
      ),
  );

  test.each(engines)(
    "the first parallel %s deploy, either side of every record commit",
    slow,
    async (first) => {
      await using coordinator = await Coordinator.start();
      await using before = await Project.create(coordinator);
      await using whole = await before.clone();
      const runs = { ...parallel, first };
      await whole.deploy(
        "",
        ...using(first),
        "--concurrency",
        runs.concurrency,
      );
      const writes = whole.shared!.proxy.writes.filter((w) => w.changesRecord);
      expect(writes.length).toBeGreaterThan(0);
      const cuts = writes.flatMap((_, record) =>
        (["lost", "kept"] as const).map((effect) => ({ record, effect })),
      );
      await forEach(
        cuts,
        ({ record, effect }) => `record ${record + 1}, ${effect}`,
        (cut) => killAndRunAgain(before, create, cut, runs),
      );
    },
  );

  // The code and the state are the same again, so only the state's note of the
  // unfinished update tells deploy to send the old values.
  test("an update that the user then takes back", async () => {
    await using before = await deployed("");
    const app = "visibility=60 delay=9 greeting=changed";
    await using whole = await before.clone();
    await whole.deploy(app, "--concurrency", "1");
    const cuts = afterWrites(whole.cloud.requests);
    expect(cuts).toHaveLength(3);
    await forEach(
      cuts,
      ({ at }) => `write ${at + 1}, ${whole.cloud.writes[at]}`,
      async (cut) => {
        await using project = await before.clone();
        project.cloud.intercept({
          ...cut,
          then: () => running.signal("SIGKILL"),
        });
        const running = project.start(
          ["deploy", "--live", "--no-compile", "--concurrency", "1"],
          { app },
        );
        expect((await running.done).code).toBeNull();
        project.expireLease();
        await project.deploy("", "--no-drift-detection");
        await expectSettled(project);
      },
    );
  });

  test("the first deploy, one call at a time", slow, () =>
    killAtCalls(create, native, aroundWrites),
  );
  test(
    "a deploy that changes everything, with several calls at once",
    slow,
    () => killAtCalls(change, parallel, aroundWrites),
  );
  test.each([create, change])("$name, at a read", slow, (scenario) =>
    killAtCalls(scenario, native, beforeReads),
  );
  test.each([create, destroy])(
    "$name, from engine to engine",
    slow,
    async (scenario) => {
      await killAtCalls(scenario, toTypescript, aroundWrites);
      await killAtCalls(scenario, toBlood, aroundWrites);
    },
  );
});
