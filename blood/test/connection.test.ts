import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { engines, expectSettled, forEach } from "./helpers/checks";
import { Coordinator } from "./helpers/coordinator";
import { Project } from "./helpers/project";
import {
  args,
  change,
  cloudCalls,
  expectGone,
  keptWrites,
  lostWrites,
  pointsOf,
  sleepAt,
} from "./helpers/sleep";
import { faults } from "./helpers/state-proxy";

let coordinator: Coordinator;
beforeAll(async () => {
  coordinator = await Coordinator.start();
});
afterAll(() => coordinator[Symbol.asyncDispose]());

// These mostly wait for timers of the CLIs. Together they start so many
// processes that a busy machine needs more than a minute.
const options = { timeout: 120_000 };
describe("shared state, with one run at a time", options, () => {
  describe.each(engines)("%s on a connection", (engine) => {
    test.concurrent.each(Object.entries(faults))(
      "that %s",
      async (_name, fault) => {
        await using project = await Project.create(coordinator);
        await project.deploy(change.from);
        project.shared!.proxy.route = fault;
        await project.ok(args("deploy", engine), { app: change.app });
        await expectSettled(project, change.app);
        await project.ok(args("destroy", engine), { app: change.app });
        expectGone(project);
      },
    );
  });

  test.each(engines)(
    "%s goes on after its lease ended, as nobody took the lock",
    async (engine) => {
      await using before = await Project.create(coordinator);
      await before.deploy(change.from);
      const points = await pointsOf(before, change, engine);
      await forEach(
        [lostWrites, keptWrites, cloudCalls].map((kind) => kind(points)[0]!),
        ({ name }) => name,
        async (point) => {
          await using project = await before.clone();
          await using sleeper = await sleepAt(project, change, engine, point);
          const { code, stderr } = await sleeper.wake();
          expect(code, stderr).toBe(0);
          await expectSettled(project, change.app, ["blood"]);
        },
      );
    },
  );
});
