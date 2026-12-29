import {
  afterAll,
  beforeAll,
  describe,
  expect,
  onTestFailed,
  test,
} from "vitest";
import { expectSettled, forEach, using, type Engine } from "./helpers/checks";
import { cloudflareError } from "./helpers/cloud";
import { Coordinator } from "./helpers/coordinator";
import { Project } from "./helpers/project";
import {
  args,
  change,
  cloudCalls,
  during,
  expectGone,
  keptWrites,
  lostWrites,
  pointsOf,
  sleepAt,
  small,
  type Point,
  type Scenario,
} from "./helpers/sleep";

const rotation: Scenario = {
  // The second Worker needs the value of a token that the first has already.
  from: "workers token",
  command: "deploy",
  app: "workers token second",
};
const destroy: Scenario = { from: small, command: "destroy", app: small };
const undone: Scenario = { ...change, then: "destroy" };

/** When it wakes up, seen from the run that takes over. */
type Moment = "just locked" | "finished";

type Direction = { first: Engine; second: Engine };
const directions: Direction[] = [
  { first: "blood", second: "typescript" },
  { first: "typescript", second: "blood" },
];

let coordinator: Coordinator;
beforeAll(async () => {
  coordinator = await Coordinator.start();
});
afterAll(() => coordinator[Symbol.asyncDispose]());

test.each(directions)(
  "$first cannot clear a delete mark after $second takes over",
  async ({ first, second }) => {
    await using project = await Project.create(coordinator);
    const app = "without=jobs without=audit without=settings without=mail";
    await project.deploy(app, ...using(second));
    const { cloud } = project;
    cloud.resetRequests();
    cloud.refuse = ({ name }) =>
      name === "DELETE /r2/buckets/inventory-photos"
        ? cloudflareError(
            409,
            10008,
            "The bucket you tried to delete (inventory-photos) is not empty (account acc).",
          )
        : undefined;
    await using sleeper = await sleepAt(
      project,
      { from: app, command: "destroy", app },
      first,
      { name: "photos", write: 1, effect: "lost" },
    );
    expect(cloud.requests.map(({ name }) => name)).toContain(
      "GET /r2/buckets/inventory-photos",
    );
    expect(project.records()[0]?.pendingDelete).toBe(true);
    cloud.refuse = undefined;
    await project.destroy(app, ...using(second));
    const late = await sleeper.wake();
    expect(late.writes).toEqual([]);
    expect(late.cloudCalls).toEqual([]);
    expectGone(project);
  },
);

const handler = 'export default {fetch() {return new Response("ok")}}';

/** Pauses the project's next run when it has the lock. */
function pauseWithLock(project: Project) {
  const locked = Promise.withResolvers<void>();
  const resumed = Promise.withResolvers<void>();
  project.shared!.proxy.route = async (write) => {
    await write.send();
    if (write.takesLock) {
      locked.resolve();
      await resumed.promise;
    }
    write.answer();
  };
  return { locked: locked.promise, resume: resumed.resolve };
}

/** Each Worker has the value that the token has now. */
function expectCurrentToken({ cloud }: Project): void {
  const values = [...cloud.tokens.values()].map(({ value }) => value);
  for (const { name, version } of cloud.workers.values()) {
    for (const { type, text } of version?.bindings ?? []) {
      if (type === "secret_text") {
        expect(values, `token of ${name}`).toContain(text);
      }
    }
  }
}

/** What a run still did after another one took over. */
type Late = { writes: string[]; cloudCalls: string[] };

type Takeover = {
  scenario: Scenario;
  points: (all: Point[]) => Point[];
  moment: Moment;
  expectLate?: (late: Late, project: Project) => void;
};

function expectNothing({ writes, cloudCalls }: Late): void {
  expect(writes, "late writes").toEqual([]);
  expect(cloudCalls, "late calls to the cloud").toEqual([]);
}

async function takeOver(
  before: Project,
  { first, second }: Direction,
  { scenario, moment, expectLate = expectNothing }: Takeover,
  point: Point,
  progress: (stage: string) => void,
): Promise<void> {
  progress("cloning the project");
  await using project = await before.clone();
  const { command, app } = scenario;
  progress(`waiting for ${first} to reach the interruption`);
  await using sleeper = await sleepAt(project, scenario, first, point);
  const next = scenario.then ?? command;

  const pause = moment === "just locked" ? pauseWithLock(project) : undefined;
  progress(`waiting for ${second} to ${pause ? "take the lock" : next}`);
  await using other = project.start(args(next, second), { app });
  if (pause) {
    await during(other, pause.locked);
  } else {
    const result = await other.done;
    expect(result.code, result.stderr + result.stdout).toBe(0);
  }
  progress(`waking ${first}`);
  const late = await sleeper.wake().finally(() => pause?.resume());
  progress(`finishing ${second} ${next}`);
  const { code, stderr } = await other.done;
  progress("checking state and plan");

  expectLate(late, project);
  expect(code, stderr).toBe(0);
  if (next === "destroy") expectGone(project);
  // The Blood engine plans in half the time.
  else await expectSettled(project, app, ["blood"]);
}

async function takeOverAtEach(
  before: Project,
  all: Point[],
  direction: Direction,
  takeover: Takeover,
): Promise<void> {
  const chosen = takeover.points(all);
  expect(chosen.length, JSON.stringify(all)).toBeGreaterThan(0);
  const label = (point: Point) =>
    "write" in point
      ? `record write ${point.write + 1}, ${point.name}`
      : `${point.name} #${point.occurrence}`;
  // A test timeout interrupts the sweep before forEach can report its errors.
  const started = performance.now();
  const events: string[] = [];
  onTestFailed(() => console.error(events.join("\n")));
  await forEach(chosen, label, async (point) => {
    const progress = (stage: string) => {
      const elapsed = ((performance.now() - started) / 1000).toFixed(1);
      events.push(`${elapsed}s ${label(point)} — ${stage}`);
    };
    await takeOver(before, direction, takeover, point, progress);
    progress("done");
  });
}

/** The intents to create, update, replace and delete. */
const firstOfEachRecord = (points: Point[]) =>
  points.filter(
    ({ name }, at) => points.findIndex((point) => point.name === name) === at,
  );
const everyWrite = (points: Point[]) => points;

describe.each(directions)(
  "$first falls asleep, and $second takes over",
  (direction) => {
    // Each replay gets a clone. Only the reference deployment and its trace
    // are shared. The command after takeover cannot affect that trace.
    const fixtures = new Map<Scenario, { before: Project; points: Point[] }>();
    afterAll(async () => {
      for (const { before } of fixtures.values()) {
        await before[Symbol.asyncDispose]();
      }
    });

    const run = (takeover: Takeover) => async () => {
      const scenario =
        takeover.scenario === undone ? change : takeover.scenario;
      let fixture = fixtures.get(scenario);
      if (!fixture) {
        const before = await Project.create(coordinator);
        try {
          await before.write("api.mjs", handler);
          await before.write("second.mjs", handler);
          await before.deploy(scenario.from);
          const points = await pointsOf(before, scenario, direction.first);
          expect(cloudCalls(points).length).toBeGreaterThan(1);
          if (scenario === change) {
            expect(
              firstOfEachRecord(lostWrites(points)).length,
            ).toBeGreaterThan(1);
          }
          fixture = { before, points };
          fixtures.set(scenario, fixture);
        } catch (error) {
          await before[Symbol.asyncDispose]();
          throw error;
        }
      }
      await takeOverAtEach(fixture.before, fixture.points, direction, takeover);
    };

    function testWrites(choose: (points: Point[]) => Point[]): void {
      const lost = (all: Point[]) => choose(lostWrites(all));
      const kept = (all: Point[]) => choose(keptWrites(all));

      test(
        "the write arrives late",
        run({
          scenario: change,
          points: lost,
          moment: "just locked",
        }),
      );
      test(
        "the write arrives after a destroy",
        run({ scenario: undone, points: lost, moment: "finished" }),
      );
      test(
        "the write arrives after the same deploy",
        run({ scenario: change, points: lost, moment: "finished" }),
      );

      test(
        "the answer arrives late",
        run({ scenario: change, points: kept, moment: "just locked" }),
      );
    }

    describe("during the first write of each record", () =>
      testWrites(firstOfEachRecord));
    describe("during every write", { timeout: 300_000, tags: ["slow"] }, () =>
      testWrites(everyWrite),
    );

    test(
      "during a call to the cloud",
      run({ scenario: change, points: cloudCalls, moment: "finished" }),
    );
    test(
      "during a call of a destroy",
      run({ scenario: destroy, points: cloudCalls, moment: "finished" }),
    );
    const phase = (name: string) => {
      if (name.includes("/tokens/")) return "token";
      if (name.endsWith("/versions")) return "version";
      return "Worker";
    };
    test.each(["token", "Worker", "version"])(
      "during a call of a rotation (%s)",
      (part) =>
        run({
          scenario: rotation,
          points: (all) =>
            cloudCalls(all).filter(({ name }) => phase(name) === part),
          moment: "finished",
          expectLate(late, project) {
            expectCurrentToken(project);
            expectNothing(late);
          },
        })(),
    );
  },
);
