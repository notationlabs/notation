import { existsSync } from "node:fs";
import { chmod, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { engines, expectSettled } from "./helpers/checks";
import { Coordinator, token } from "./helpers/coordinator";
import { beyondLogin } from "./helpers/cloud";
import { Project } from "./helpers/project";
import { args, change, LEASE, setClock, small } from "./helpers/sleep";
import { deliver, StateProxy } from "./helpers/state-proxy";

let coordinator: Coordinator;
beforeAll(async () => {
  coordinator = await Coordinator.start();
});
afterAll(() => coordinator[Symbol.asyncDispose]());

/** The app has no TypeScript CLI, neither here nor in its node_modules. */
const alone = { env: { NOTATION_TYPESCRIPT_CLI: "" } };

/** Runs a command, and counts its requests to the coordinator. */
async function requests(
  project: Project,
  command: "deploy" | "destroy",
  app: string,
): Promise<Record<string, number>> {
  const { posts } = project.shared!.proxy;
  posts.length = 0;
  await project.ok(args(command, "blood"), { app, ...alone });
  const counts: Record<string, number> = {};
  for (const operation of posts) {
    counts[operation] = (counts[operation] ?? 0) + 1;
  }
  return counts;
}

test("an unsupported curl option stops the state request without retrying", async () => {
  await using project = await Project.create(coordinator);
  await project.write(
    "curl",
    `#!/bin/sh
# The checks of the logins, which come first, still work.
case "$*" in
  *state.fake*) ;;
  *) PATH="\${PATH#*:}" exec curl "$@" ;;
esac
exec 0<&-
echo "curl: option --variable: is unknown" >&2
exit 2
`,
  );
  await chmod(join(project.dir, "curl"), 0o700);
  const result = await project.run(["deploy", "--live", "--no-compile"], {
    app: small,
    env: { PATH: `${project.dir}:${project.env().PATH}` },
  });
  expect(result.code).toBe(2);
  expect(result.stderr).toContain("curl 8.3.0 or newer");
  expect(project.shared!.proxy.posts).toEqual([]);
});

test("provider discovery, login and review share a single read before the lock", async () => {
  await using project = await Project.create(coordinator);
  await project.deploy(small);
  const { posts } = project.shared!.proxy;
  posts.length = 0;
  await project.ok(["deploy", "--live", "--no-compile"], { app: small });
  expect(posts).toEqual(["records", "lock", "unlock"]);
});

test("Blood sends few requests, and needs no TypeScript CLI", async () => {
  await using project = await Project.create(coordinator);
  const counts = {
    create: await requests(project, "deploy", small),
    unchanged: await requests(project, "deploy", small),
    change: await requests(project, "deploy", change.app),
    destroy: await requests(project, "destroy", change.app),
  };
  expect(counts).toEqual({
    // The review reads the records before the lock. A write comes before each
    // create, after it, and after the read that completes it.
    create: {
      records: 1,
      lock: 1,
      target: 1,
      upgrade: 1,
      write: 3 * 5,
      unlock: 1,
    },
    unchanged: { records: 1, lock: 1, unlock: 1 },
    // Each delete first writes that it has started. If it is interrupted, the
    // next run can check whether the resource still exists.
    change: {
      records: 1,
      lock: 1,
      write: 10,
      pendingDelete: 1,
      remove: 1,
      unlock: 1,
    },
    destroy: { records: 1, lock: 1, pendingDelete: 5, remove: 5, unlock: 1 },
  });
});

test.each(["dotenv", "op"])(
  "Blood reads the state token from %s",
  async (source) => {
    await using project = await Project.create(coordinator);
    await project.write(".env", `TOKEN=${token}\n`);
    const field = { id: "credential", value: token };
    await project.write(
      "item",
      JSON.stringify({ id: "abc", version: 1, fields: [field] }),
    );
    await project.ok(args("deploy", "blood"), {
      app: `${small} state-token=${source}`,
      env: { ...alone.env, STATE_TOKEN: undefined, OP_SAMPLE: token },
    });
    await expectSettled(project, small);
  },
);

describe.each(engines)("an old coordinator, with %s", (engine) => {
  test("is refused", async () => {
    await using project = await Project.create(coordinator);
    await project.deploy(small);
    project.shared!.proxy.old = true;
    const before = project.records();
    project.cloud.resetRequests();
    for (const command of ["deploy", "destroy"] as const) {
      const { code, stderr } = await project.run(args(command, engine), {
        app: change.app,
      });
      expect(code).toBe(2);
      expect(stderr).toMatch(/The state store is too old.*store operator/);
    }
    expect(project.cloud.writes).toEqual([]);
    expect(project.records()).toEqual(before);
  });
});

test("Blood checks the coordinator before binding the first AWS resource", async () => {
  await using project = await Project.create(coordinator);
  project.shared!.proxy.omitsTarget = true;
  const result = await project.run(args("deploy", "blood"), { app: small });
  expect(result.stderr).toMatch(/The state store is too old.*store operator/);
  expect(project.cloud.requests.filter(beyondLogin)).toEqual([]);
  expect(project.records()).toEqual([]);
});

test("Blood asks for an upgrade when the store doesn't return the AWS target", async () => {
  await using project = await Project.create(coordinator);
  await project.deploy(small);
  const before = project.records();
  project.shared!.proxy.omitsTarget = true;
  project.cloud.resetRequests();
  for (const command of ["deploy", "destroy"] as const) {
    const { code, stderr } = await project.run(args(command, "blood"), {
      app: small,
    });
    expect(code).toBe(2);
    expect(stderr).toMatch(/The state store is too old.*store operator/);
  }
  expect(project.cloud.requests.filter(beyondLogin)).toEqual([]);
  expect(project.records()).toEqual(before);
});

test("Blood stops when someone publishes an old coordinator during a deploy", async () => {
  await using project = await Project.create(coordinator);
  await project.deploy(small);
  const { proxy } = project.shared!;
  project.cloud.resetRequests();
  proxy.route = async (write) => {
    if (write.changesRecord) proxy.old = true;
    await write.send();
    write.answer();
  };
  const { code, stdout } = await project.run(args("deploy", "blood"), {
    app: change.app,
  });
  expect(code).toBe(1);
  expect(stdout).toMatch(/The state store is too old.*store operator/);
  expect(project.cloud.writes).toEqual([]);

  proxy.old = false;
  proxy.route = deliver;
  await project.shared!.object.advance(LEASE);
  await project.ok(args("deploy", "blood"), { app: change.app });
  await expectSettled(project, change.app);
});

test("Blood checks the lock after it waited for AWS credentials", async () => {
  await using project = await Project.create(coordinator);
  await project.deploy(small);
  const { object } = project.shared!;
  const proxy = await StateProxy.start(object.url);
  const clock = join(project.dir, "clock");
  await setClock(clock, 0);
  const busy = join(project.dir, "aws-busy");
  proxy.route = async (write) => {
    if (write.changesRecord) await writeFile(busy, "");
    await write.send();
    write.answer();
  };
  await using run = project.start(args("deploy", "blood"), {
    app: change.app,
    proxy,
    clock,
    env: {
      AWS_PROFILE: "short",
      AWS_EXPIRES: new Date(Date.now() + 240_000).toISOString(),
    },
  });
  await expect
    .poll(() => existsSync(join(project.dir, "aws-waits")), { timeout: 20_000 })
    .toBe(true);

  proxy.sleep();
  await setClock(clock, LEASE);
  await object.advance(LEASE);
  await project.ok(args("deploy", "blood"), { app: change.app });
  project.cloud.resetRequests();
  await proxy.wake();
  await rm(busy);

  const { code, stdout } = await run.done;
  await proxy.stop();
  expect(code).toBe(1);
  expect(stdout).toMatch(/took the lock/);
  expect(project.cloud.writes).toEqual([]);
  await expectSettled(project, change.app);
});

test("Blood goes on when the wall clock is set back", async () => {
  await using project = await Project.create(coordinator);
  const clock = join(project.dir, "clock");
  await setClock(clock, 0);
  let moved = false;
  project.shared!.proxy.route = async (write) => {
    if (write.changesRecord && !moved) {
      moved = true;
      await setClock(clock, 31_000, -600_000);
    }
    await write.send();
    write.answer();
  };
  await project.ok(args("deploy", "blood"), { app: small, clock });
  await expectSettled(project, small);
});
