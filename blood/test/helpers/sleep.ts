import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "vitest";
import { using, type Engine } from "./checks";
import type { Project, Running } from "./project";
import { deliver, StateProxy } from "./state-proxy";

// More than the 60 seconds that a lease lasts.
export const LEASE = 61_000;

export type Command = "deploy" | "destroy";

export type Scenario = {
  /** The app that is deployed before. */
  from: string;
  /** What the run that falls asleep does, and to which app. */
  command: Command;
  app: string;
  /** What the run that takes over does, if not the same. */
  then?: Command;
};

/** Where a run is when its machine falls asleep. */
export type Point =
  /** At a write of a record, before or after the coordinator gets it. */
  | { name: string; write: number; effect: "lost" | "kept" }
  /** At a change in the cloud, which happens. Its reply waits. */
  | { name: string; occurrence: number };

export const small = "without=mail without=photos without=audit";

/** A create, an update, a replacement and a delete. */
export const change: Scenario = {
  from: small,
  command: "deploy",
  app: "visibility=60 key=welcome without=mail without=photos without=limit",
};

export function args(command: Command, engine: Engine): string[] {
  const flags = command === "deploy" ? ["--no-compile", "--yes"] : ["--yes"];
  return [
    ...[command, "--live", ...flags],
    ...[...using(engine), "--concurrency", "1"],
  ];
}

/** Waits for `event`, and fails if the run ends before it. */
export function during<T>(run: Running, event: Promise<T>): Promise<T> {
  const ended = run.done.then(({ code, stderr }) => {
    throw new Error(`The run ended early with ${code}\n${stderr}`);
  });
  return Promise.race([event, ended]);
}

/** Moves the clocks of a run. The wall clock can move by another time. */
export async function setClock(
  file: string,
  uptime: number,
  wall = uptime,
): Promise<void> {
  await writeFile(`${file}.new`, `${uptime} ${wall}`);
  await rename(`${file}.new`, file);
}

/** Starts a run whose machine falls asleep at `point`. */
export async function sleepAt(
  project: Project,
  { command, app }: Scenario,
  engine: Engine,
  point: Point,
) {
  const { cloud } = project;
  const proxy = await StateProxy.start(project.shared!.object.url);
  const asleep = Promise.withResolvers<void>();
  // The order of independent reads can change between the probe and the replay.
  let seen = 0;
  const stall =
    "occurrence" in point
      ? cloud.stall(
          (request) =>
            request.writes &&
            operation(request.name) === point.name &&
            ++seen === point.occurrence,
        )
      : undefined;
  void stall?.reached.then(asleep.resolve);
  const sending: Promise<void>[] = [];
  if ("write" in point) {
    let before = point.write;
    proxy.route = async (write) => {
      // The CLI sends this write again when it is awake.
      if (before < 0) return;
      const here = write.changesRecord && before-- === 0;
      if (!here || point.effect === "kept") {
        const sent = write.send();
        sending.push(sent);
        await sent;
      }
      if (here) asleep.resolve();
      else if (before >= 0) write.answer();
    };
  }
  const clock = join(project.dir, "clock");
  await setClock(clock, 0);
  const run = project.start(args(command, engine), {
    app,
    proxy,
    clock,
  });
  try {
    await during(run, asleep.promise);

    await Promise.all(sending);
    proxy.sleep();
    await setClock(clock, LEASE);
    await project.shared!.object.advance(LEASE);
  } catch (error) {
    stall?.resume();
    await run[Symbol.asyncDispose]();
    await proxy.stop();
    throw error;
  }

  return {
    async [Symbol.asyncDispose]() {
      stall?.resume();
      await run[Symbol.asyncDispose]();
      await proxy.stop();
    },
    /** Wakes the machine, and returns what the run still did. */
    async wake() {
      const calls = cloud.writes.length;
      const known = new Set(proxy.writes.filter((write) => write.result));
      proxy.route = deliver;
      await during(run, proxy.wake());
      // The new owner can already have replaced the uploaded version. Let
      // the old Blood CLI make every visibility check without the backoff.
      if (
        engine === "blood" &&
        "occurrence" in point &&
        point.name.endsWith("/versions")
      ) {
        await writeFile(clock + ".skip-sleeps", "");
      }
      stall?.resume();
      const { code, stderr } = await run.done;
      return {
        code,
        stderr,
        cloudCalls: cloud.writes.slice(calls),
        writes: proxy.writes
          .filter(
            (write) =>
              write.changesRecord &&
              write.result === "committed" &&
              !known.has(write),
          )
          .map(({ name }) => name),
      };
    },
  };
}

export function expectGone(project: Project): void {
  expect(project.records()).toEqual([]);
  expect(project.cloud.inventory()).toEqual([]);
  expect(project.holder()).toBeNull();
}

// A newly created Worker has a different random suffix on each replay.
function operation(name: string): string {
  return name.replace(/(--dev--[\w-]+)-[0-9a-f]{8}(?=\/|$)/, "$1");
}

/** Every point of a run, in the order of a run that nothing disturbs. */
export async function pointsOf(
  before: Project,
  { command, app }: Scenario,
  engine: Engine,
): Promise<Point[]> {
  await using project = await before.clone();
  await project.ok(args(command, engine), { app });
  const { writes } = project.shared!.proxy;
  const seen = new Map<string, number>();
  return [
    ...writes
      .filter((write) => write.changesRecord)
      .flatMap(({ name }, write): Point[] => [
        { name: `${name}, lost`, write, effect: "lost" },
        { name: `${name}, kept`, write, effect: "kept" },
      ]),
    ...project.cloud.writes.map((call) => {
      const name = operation(call);
      const occurrence = (seen.get(name) ?? 0) + 1;
      seen.set(name, occurrence);
      return { name, occurrence };
    }),
  ];
}

export const lostWrites = (all: Point[]) =>
  all.filter((point) => "write" in point && point.effect === "lost");
export const keptWrites = (all: Point[]) =>
  all.filter((point) => "write" in point && point.effect === "kept");
export const cloudCalls = (all: Point[]) =>
  all.filter((point) => "occurrence" in point);
