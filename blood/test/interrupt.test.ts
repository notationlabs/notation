import { availableParallelism } from "node:os";
import { describe, expect, test } from "vitest";
import {
  expectSettled,
  recordedInventory,
  using,
  type Engine,
} from "./helpers/checks";
import type { CloudRequest } from "./helpers/cloud";
import { Project } from "./helpers/project";

// Each check runs a few processes that mostly wait for one another.
const workers = Math.max(4, Math.floor(availableParallelism() / 2));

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

type Cut = { at: number; effect: "lost" | "kept" };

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
function deleteStrays({ cloud, records }: Project): void {
  const known = recordedInventory(
    records().filter((record) => record.lastOperation !== "creating"),
  );
  const strays = cloud
    .inventory()
    .filter((item) => /^(namespace|queue) /.test(item) && !known.includes(item))
    .map((item) => item.split(" ")[1]!);
  expect(strays, "what the user has to delete").not.toEqual([]);
  for (const id of strays) {
    cloud.namespaces.delete(id);
    cloud.queues.delete(id);
  }
}

async function killAndRunAgain(
  before: Project,
  { command, app }: Scenario,
  cut: Cut,
  { first, second, concurrency }: Runs,
): Promise<void> {
  await using project = await before.clone();
  const { cloud } = project;
  const args = [command, "--live", "--yes"];
  if (command === "deploy") args.push("--no-compile");

  cloud.intercept({ ...cut, then: () => running.signal("SIGKILL") });
  const running = project.start(
    [...args, ...using(first), "--concurrency", concurrency],
    { app },
  );
  const killed = await running.done;
  expect(killed.code, "exit code of the killed run").toBeNull();
  project.expireLease();

  const again = () => project.run([...args, ...using(second)], { app });
  let result = await again();
  if (
    result.code === 1 &&
    /already has a|already exists/.test(result.stdout + result.stderr)
  ) {
    // The TypeScript engine can make several resources before it records one.
    if (first === "blood") expect(cut.effect).toBe("kept");
    deleteStrays(project);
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
}

/** Runs checks side by side, and reports every one that fails. */
async function forEach<T>(
  items: T[],
  label: (item: T) => string,
  check: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  const failures: string[] = [];
  await Promise.all(
    Array.from({ length: workers }, async () => {
      for (let item = queue.shift(); item; item = queue.shift()) {
        try {
          await check(item);
        } catch (error) {
          failures.push(`${label(item)}\n${(error as Error).message}`);
        }
      }
    }),
  );
  if (failures.length) {
    throw new Error(
      `${failures.length} of ${items.length} failed\n\n${failures.join("\n\n")}`,
    );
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
  choose: (requests: CloudRequest[]) => Cut[],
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
    ({ at, effect }) => `call ${at + 1}, ${requests[at]!.name}, ${effect}`,
    (cut) => killAndRunAgain(before, scenario, cut, runs),
  );
}

/** Before and after each change that the cloud makes. */
const aroundWrites = (requests: CloudRequest[]) =>
  requests.flatMap(({ writes }, at): Cut[] =>
    writes
      ? [
          { at, effect: "lost" },
          { at, effect: "kept" },
        ]
      : [],
  );

/** After each change, when the state doesn't have it yet. */
const afterWrites = (requests: CloudRequest[]) =>
  aroundWrites(requests).filter((cut) => cut.effect === "kept");

/** At the first read after a change, when the state has only a part of it. */
const beforeReads = (requests: CloudRequest[]) =>
  requests.flatMap(({ writes }, at): Cut[] =>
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
      ({ at }) => `call ${at + 1}, ${whole.cloud.requests[at]!.name}`,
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
