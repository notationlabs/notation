import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  expectSettled,
  forEach,
  testKnownFault,
  type Engine,
  type KnownFault,
} from "./helpers/checks";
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

const expectNoWrites = ({ writes }: Late) =>
  expect(writes, "late writes").toEqual([]);
const expectNoCalls = ({ cloudCalls }: Late) =>
  expect(cloudCalls, "late calls to the cloud").toEqual([]);
function expectNothing(late: Late): void {
  expectNoWrites(late);
  expectNoCalls(late);
}

async function takeOver(
  before: Project,
  { first, second }: Direction,
  { scenario, moment, expectLate = expectNothing }: Takeover,
  point: Point,
): Promise<void> {
  await using project = await before.clone();
  const { command, app } = scenario;
  await using sleeper = await sleepAt(project, scenario, first, point);
  const next = scenario.then ?? command;

  const pause = moment === "just locked" ? pauseWithLock(project) : undefined;
  const other = project.start(args(next, second), { app });
  if (pause) await during(other, pause.locked);
  else expect((await other.done).code).toBe(0);
  const late = await sleeper.wake();
  pause?.resume();
  const { code, stderr } = await other.done;

  expectLate(late, project);
  expect(code, stderr).toBe(0);
  if (next === "destroy") expectGone(project);
  // The Blood engine plans in half the time.
  else await expectSettled(project, app, ["blood"]);
}

async function takeOverAtEach(
  direction: Direction,
  takeover: Takeover,
): Promise<void> {
  const { scenario, points } = takeover;
  await using before = await Project.create(coordinator);
  await before.write("api.mjs", handler);
  await before.write("second.mjs", handler);
  await before.deploy(scenario.from);
  const chosen = points(await pointsOf(before, scenario, direction.first));
  expect(chosen.length).toBeGreaterThan(1);
  await forEach(
    chosen,
    ({ name }) => name,
    (point) => takeOver(before, direction, takeover, point),
  );
}

const lateWrite: KnownFault = {
  reason: "the coordinator doesn't check who has the lock",
  error: /late writes/,
};
const lateCall: KnownFault = {
  reason: "Blood doesn't check the lock between a write and a call",
  error: /late calls to the cloud/,
};
const revokedToken: KnownFault = {
  reason: "nothing checks the lock between the calls that deploy a Worker",
  error: /^(PATCH|POST) \/workers\/workers[^]*token of/,
};

/** The intents to create, update, replace and delete. */
const firstOfEachRecord = (points: Point[]) =>
  points.filter(
    ({ name }, at) => points.findIndex((point) => point.name === name) === at,
  );
const everyWrite = (points: Point[]) => points;

describe.each(directions)(
  "$first falls asleep, and $second takes over",
  (direction) => {
    const run = (takeover: Takeover) => () =>
      takeOverAtEach(direction, takeover);

    function testWrites(choose: (points: Point[]) => Point[]): void {
      const lost = (all: Point[]) => choose(lostWrites(all));
      const kept = (all: Point[]) => choose(keptWrites(all));

      testKnownFault(
        "the write arrives late",
        lateWrite,
        run({
          scenario: change,
          points: lost,
          moment: "just locked",
          expectLate: expectNoWrites,
        }),
      );
      testKnownFault(
        "the write arrives after a destroy",
        lateWrite,
        run({ scenario: undone, points: lost, moment: "finished" }),
      );
      test(
        "the write arrives after the same deploy",
        run({ scenario: change, points: lost, moment: "finished" }),
      );

      const name = "the answer arrives late";
      const answerArrivesLate = run({
        scenario: change,
        points: kept,
        moment: "just locked",
        expectLate: expectNoCalls,
      });
      if (direction.first === "blood") {
        testKnownFault(name, lateCall, answerArrivesLate);
      } else {
        test(name, answerArrivesLate);
      }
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
    testKnownFault(
      "during a call of a rotation",
      revokedToken,
      run({
        scenario: rotation,
        points: cloudCalls,
        moment: "finished",
        expectLate(late, project) {
          expectCurrentToken(project);
          expectNothing(late);
        },
      }),
    );
  },
);
