import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { changes, engines, recordedInventory, using } from "./helpers/checks";
import { FakeCloud } from "./helpers/cloud";
import { Coordinator } from "./helpers/coordinator";
import { Orders } from "./helpers/orders";
import { Project, type RunOptions, planNodes } from "./helpers/project";

const west = "123456789012/eu-west-2";
const east = "123456789012/us-east-1";
const bus = "without=jobs without=mail without=settings without=photos";
const busAndQueues = "without=mail without=settings without=photos";
const inEast = { AWS_REGION: "us-east-1" };
const inOtherAccount = { AWS_ACCESS_KEY_ID: "other" };
const aBus = [expect.stringMatching(/^bus /)];
const commands = ["plan", "deploy", "destroy"] as const;
const changedAccount =
  "AWS credentials changed from account 123456789012 to 999999999999";

/** Gives us-east-1 and the credentials `other` a cloud of their own. */
function addClouds(project: Project) {
  const clouds = { east: new FakeCloud(), other: new FakeCloud() };
  clouds.other.account = "999999999999";
  project.cloud.routeTo = (host, request) =>
    request.headers.authorization?.includes("Credential=other/")
      ? clouds.other
      : host.includes(".us-east-1.")
        ? clouds.east
        : undefined;
  return clouds;
}

function run(
  project: Project,
  command: string,
  flags: string[],
  options: RunOptions = {},
) {
  const extra = command === "plan" ? [] : ["--yes"];
  if (command === "deploy") extra.push("--no-compile");
  return project.run([command, "--live", ...extra, ...flags], {
    app: bus,
    ...options,
  });
}

/**
 * A profile that gives the account of `project.cloud` once, and then the
 * credentials `other`. Its first session lasts `lifetime` milliseconds.
 */
async function switchingProfile(project: Project, lifetime: number) {
  const script = join(project.dir, "aws");
  await writeFile(
    script,
    `#!/bin/sh
key=fake
if test -e "$HOME/asked"; then key=other; fi
touch "$HOME/asked"
printf '{"Version":1,"AccessKeyId":"%s","SecretAccessKey":"fake","SessionToken":"temporary","Expiration":"%s"}' "$key" "$AWS_EXPIRES"
`,
    { mode: 0o755 },
  );
  const config = join(project.dir, "config");
  await writeFile(config, `[profile short]\ncredential_process = ${script}\n`);
  return {
    PATH: `${project.dir}:${project.env().PATH}`,
    AWS_CONFIG_FILE: config,
    AWS_PROFILE: "short",
    AWS_ACCESS_KEY_ID: undefined,
    AWS_SECRET_ACCESS_KEY: undefined,
    AWS_EXPIRES: new Date(Date.now() + lifetime).toISOString(),
  };
}

/** A TypeScript app without state that creates its queues with a class of its own. */
async function statelessQueues(...names: string[]) {
  const orders = await Orders.create();
  // Its functions declare resources that need state.
  await rm(join(orders.project.dir, "runtime"), { recursive: true });
  await orders.project.write(
    "notation.config.ts",
    `import { defineConfig } from "@notation/core/config";
export default defineConfig({ app: "orders", entry: "infra/main.ts", state: false, defaultStage: "dev" });
`,
  );
  await orders.project.write(
    "infra/main.ts",
    `import { sqs } from "@notation/aws/resources";
import { stateless } from "@notation/resource";
const Queue = stateless(sqs.Queue, {
  config: ["QueueName"],
  async deploy(queue, context) {
    const params = await queue.getParams();
    return context.change("create", (operation) => queue.create(params, operation));
  },
});
for (const QueueName of ${JSON.stringify(names)}) new Queue(QueueName, { config: { QueueName } });
`,
  );
  return orders;
}

/**
 * A TypeScript app with state. Its bus has a built-in type, and its queue
 * a class of the app that calls the AWS clients of `@notation/aws`.
 */
async function ownQueue() {
  const orders = await Orders.create();
  await rm(join(orders.project.dir, "runtime"), { recursive: true });
  await orders.project.write(
    "infra/main.ts",
    `import { eventBridge, sqs } from "@notation/aws/resources";
import { declareDetached, defineResource } from "@notation/resource";
import * as v from "valibot";

const queue = declareDetached(() => new sqs.Queue("queue", { config: {} }));
const Mailbox = defineResource({
  type: "acme/queues/Mailbox",
  provider: "@acme/billing/resources",
  deletes: false,
})
  .defineSchema({
    QueueUrl: { propertyType: "computed", presence: "required", primaryKey: true, value: v.string() },
    QueueName: { propertyType: "param", presence: "required", immutable: true, value: v.string() },
    VisibilityTimeout: { propertyType: "param", presence: "required", value: v.number() },
  })
  .defineOperations({
    create: (params, context) => queue.create(params, context),
    read: async (key) => {
      const { QueueUrl, QueueName, VisibilityTimeout } = await queue.read(key);
      return { QueueUrl, QueueName, VisibilityTimeout };
    },
    update: (key, patch, params, state, context) => queue.update(key, patch, params, state, context),
    delete: (key, state, context) => queue.delete(key, state, context),
  });

new eventBridge.EventBus("bus", { config: {} });
new Mailbox("jobs", { config: { QueueName: "jobs", VisibilityTimeout: 45 } });
`,
  );
  return orders;
}

const savedTarget = (project: Project) =>
  project.query<{ aws: unknown }>(
    "SELECT state FROM stores WHERE store_name = 'notation/deployment-target'",
  )[0]?.aws;

const requests = (project: Project) =>
  project.cloud.requests.map(({ name }) => name);

/** Makes the state look as if a release without the check had written it. */
function forgetTarget(project: Project) {
  project.setState("notation/deployment-target", "inventory:dev", {
    aws: null,
  });
}

/** Leaves only the name, as an unfinished read of the bus does. */
function forgetArn(project: Project) {
  forgetTarget(project);
  const [record] = project.records();
  project.setState(
    "notation/resource-state-v2",
    `inventory%3Adev:${record!.id}`,
    {
      ...record,
      output: { Name: record!.output.Name },
    },
  );
}

test("Blood refuses a local copy before saving the AWS target", async () => {
  await using coordinator = await Coordinator.start();
  await using project = await Project.create(coordinator);
  await project.ok(["deploy", "--live", "--no-compile"], {
    env: { INVENTORY: bus },
  });
  project.cloud.resetRequests();

  const result = await run(project, "deploy", using("blood"));
  expect(result.code).toBe(2);
  expect(result.stderr).toContain("The shared store has no records");
  expect(requests(project)).toEqual(["sts GetCallerIdentity"]);
  expect(savedTarget(project)).toBeUndefined();
  expect(project.holder()).toBeNull();
});

describe.each(engines)("%s", (engine) => {
  const flags = using(engine);
  const other = using(engine === "blood" ? "typescript" : "blood");

  test("keeps the record if a profile changes account during destroy", async () => {
    await using project = await Project.create();
    const { other } = addClouds(project);
    await project.deploy(bus, ...flags);
    const [before] = project.records();
    const name = String(before!.output.Name);
    other.buses.add(name);
    const profile = await switchingProfile(project, 240_000);
    project.cloud.resetRequests();
    const result = await run(project, "destroy", flags, {
      env: profile,
    });
    // The SDK can finish with the original, still valid session while it
    // refreshes in the background. Neither path may delete the other bus.
    expect(other.inventory()).toEqual([`bus ${name}`]);
    if (result.code === 0) {
      expect(project.cloud.inventory()).toEqual([]);
      expect(project.records()).toEqual([]);
      return;
    }
    expect(project.cloud.inventory()).toEqual(aBus);
    const [after] = project.records();
    const { pendingDelete } = after!;
    expect(after, result.stderr).toEqual({ ...before, pendingDelete });
    expect(result.code).toBe(2);
    expect(result.stderr + result.stdout).toContain("999999999999");
    expect(project.cloud.writes).toEqual([]);
  });

  test("creates nothing in another account if a profile changes during a stateless deploy", async () => {
    await using orders = await statelessQueues("jobs");
    const { cloud } = orders.project;
    const { other } = addClouds(orders.project);
    const profile = await switchingProfile(orders.project, 3_600_000);
    const result = await orders.run(engine, ["deploy"], profile);
    expect(other.inventory()).toEqual([]);
    if (engine === "typescript") {
      // The login check and the class share the session of the same process.
      expect(result.code, result.stderr).toBe(0);
      expect([...cloud.sqs.keys()]).toHaveLength(1);
      return;
    }
    expect(result.code).toBe(1);
    expect(result.stderr + result.stdout).toContain(changedAccount);
    expect(cloud.inventory()).toEqual([]);
  });

  test("exits with 1 if a stateless deploy fails after a class has created something", async () => {
    await using orders = await statelessQueues("first", "second");
    const { cloud } = orders.project;
    let creates = 0;
    cloud.refuse = ({ name }) =>
      name === "sqs CreateQueue" && creates++ > 0
        ? {
            status: 403,
            body: JSON.stringify({ __type: "AccessDenied", message: "no" }),
          }
        : undefined;
    const result = await orders.run(engine, ["deploy"]);
    expect([...cloud.sqs.keys()], result.stderr).toHaveLength(1);
    expect(result.code).toBe(1);
    expect(result.stderr + result.stdout).not.toContain("Nothing was changed");
  });

  test("a class of the app creates nothing in another account if a profile changes during deploy", async () => {
    await using orders = await ownQueue();
    const { project } = orders;
    const { other } = addClouds(project);
    const profile = await switchingProfile(project, 3_600_000);
    const result = await orders.run(engine, ["deploy"], profile);
    expect(other.inventory()).toEqual([]);
    if (engine === "typescript") {
      expect(result.code, result.stderr).toBe(0);
      expect(project.cloud.sqs.size).toBe(1);
      return;
    }
    expect(result.code).toBe(1);
    expect(result.stderr + result.stdout).toContain(changedAccount);
    expect(project.cloud.sqs.size).toBe(0);
  });

  test.each(commands)(
    "a class of the app stays in its account if a profile changes during %s",
    async (command) => {
      await using orders = await ownQueue();
      const { project } = orders;
      const { cloud } = project;
      const { other } = addClouds(project);
      await orders.ok(engine, "deploy");
      // The other account has a queue at the same address.
      for (const [url, queue] of cloud.sqs) {
        other.sqs.set(url, { ...queue, VisibilityTimeout: "10" });
      }
      const [before, records] = [other.inventory(), project.records()];
      const [url] = cloud.sqs.keys();
      // Without a change, plan reads the queue to find drift.
      if (command === "deploy") {
        await orders.edit(
          "apps/orders/infra/main.ts",
          "VisibilityTimeout: 45",
          "VisibilityTimeout: 60",
        );
      }
      const profile = await switchingProfile(project, 3_600_000);
      const result = await orders.run(engine, [command], profile);
      expect(other.inventory()).toEqual(before);
      expect(other.sqs.get(url!)!.VisibilityTimeout).toBe("10");
      const calls = other.requests.map(({ name }) => name);
      expect(calls.filter((name) => !name.startsWith("sts "))).toEqual([]);
      if (engine === "typescript") {
        expect(result.code, result.stderr).toBe(0);
        return;
      }
      expect(result.code).not.toBe(0);
      expect(result.stderr + result.stdout).toContain(changedAccount);
      const mailbox = (list: typeof records) =>
        list.find(({ id }) => id.endsWith(":jobs"));
      expect(mailbox(project.records())?.output).toEqual(
        mailbox(records)!.output,
      );
      expect(cloud.sqs.get(url!)!.VisibilityTimeout).toBe("45");
    },
  );

  test.each(commands)(
    "a class of the app stays in its account during %s if AWS is otherwise only in the state",
    async (command) => {
      await using orders = await ownQueue();
      const { project } = orders;
      const { other } = addClouds(project);
      await orders.ok(engine, "deploy");
      for (const [url, queue] of project.cloud.sqs) other.sqs.set(url, queue);
      const before = other.inventory();
      await orders.edit(
        "apps/orders/infra/main.ts",
        'new eventBridge.EventBus("bus", { config: {} });\n',
        "",
      );
      const profile = await switchingProfile(project, 3_600_000);
      const result = await orders.run(engine, [command], profile);
      expect(other.inventory()).toEqual(before);
      const calls = other.requests.map(({ name }) => name);
      expect(calls.filter((name) => !name.startsWith("sts "))).toEqual([]);
      if (engine === "typescript") {
        expect(result.code, result.stderr).toBe(0);
      } else {
        expect(result.code).not.toBe(0);
        expect(result.stderr + result.stdout).toContain(changedAccount);
      }
    },
  );

  test("rejects an incomplete STS identity before binding a new stage", async () => {
    await using project = await Project.create();
    project.cloud.account = "123";
    const result = await run(project, "deploy", flags);
    expect(result.code).toBe(2);
    expect(requests(project)).toEqual(["sts GetCallerIdentity"]);
    expect(savedTarget(project)).toBeUndefined();
    expect(project.records()).toEqual([]);
  });

  test.each([
    "arn:aws:iam::123456789012",
    "arn:aws:iam::123456789012:",
    "invalid:aws:iam::123456789012:user/test",
    "arn:aws-us-gov:sts::123456789012:assumed-role/dev/cli",
    "arn:aws:iam::999999999999:user/test",
  ])("rejects an inconsistent STS caller %s", async (arn) => {
    await using project = await Project.create();
    project.cloud.refuse = ({ name }) =>
      name.startsWith("sts ")
        ? {
            status: 200,
            body: `<GetCallerIdentityResponse><GetCallerIdentityResult><Arn>${arn}</Arn><Account>123456789012</Account></GetCallerIdentityResult></GetCallerIdentityResponse>`,
          }
        : undefined;
    const result = await run(project, "deploy", flags);
    expect(result.code).toBe(2);
    expect(requests(project)).toEqual(["sts GetCallerIdentity"]);
    expect(savedTarget(project)).toBeUndefined();
    expect(project.records()).toEqual([]);
  });

  test("keeps a confirmed location if destroy fails after removing the local ARN", async () => {
    await using project = await Project.create();
    const clouds = addClouds(project);
    await project.deploy(busAndQueues, ...flags);
    forgetTarget(project);
    for (const record of project.records()) {
      if (record.type === "aws/eventBridge/EventBus") {
        record.output = { Name: record.output.Name };
      } else if (record.id.endsWith(":jobs")) {
        const url = String(record.output.QueueUrl);
        clouds.east.sqs.set(
          url.replace("eu-west-2", "us-east-1"),
          project.cloud.sqs.get(url)!,
        );
        project.cloud.sqs.delete(url);
        record.output = JSON.parse(
          JSON.stringify(record.output).replaceAll("eu-west-2", "us-east-1"),
        );
      }
      project.setState(
        "notation/resource-state-v2",
        `inventory%3Adev:${record.id}`,
        record,
      );
    }
    project.cloud.refuse = ({ name }) =>
      name === "events DeleteEventBus"
        ? { status: 403, body: "{}" }
        : undefined;
    const first = await run(project, "destroy", [
      ...flags,
      "--confirm-target",
      west,
    ]);
    expect(first.code).toBe(1);
    expect(project.records().map(({ id }) => id)).toEqual([
      "aws:eventbridge-bus:audit",
      "aws:sqs-queue:jobs",
    ]);
    project.cloud.refuse = undefined;
    await run(project, "destroy", other, { env: inEast });
    expect(project.records().map(({ id }) => id)).toEqual([
      "aws:eventbridge-bus:audit",
    ]);
    await project.destroy(bus, ...flags);
    expect(project.cloud.buses.size).toBe(0);
  });

  test("refuses evidence from a different partition", async () => {
    await using project = await Project.create();
    await project.deploy(bus, ...flags);
    const [record] = project.records();
    project.setState(
      "notation/resource-state-v2",
      `inventory%3Adev:${record!.id}`,
      {
        ...record,
        type: "aws/lambda/LambdaIamRole",
        output: {
          Arn: "arn:aws-us-gov:iam::123456789012:role/example",
          RoleName: "example",
        },
      },
    );
    project.cloud.resetRequests();
    const result = await run(project, "destroy", flags);
    expect(result.stderr).toContain("aws-us-gov");
    expect(project.cloud.writes).toEqual([]);
    expect(project.records()).toHaveLength(1);
  });

  test("checks the queue URL as well as the ARN", async () => {
    await using project = await Project.create();
    await project.deploy(busAndQueues, ...flags);
    const queue = project.records().find((r) => r.id.endsWith(":jobs"))!;
    queue.output.QueueUrl = String(queue.output.QueueUrl).replace(
      "eu-west-2",
      "us-east-1",
    );
    project.setState(
      "notation/resource-state-v2",
      `inventory%3Adev:${queue.id}`,
      queue,
    );
    const before = project.records();
    project.cloud.resetRequests();
    const result = await run(project, "destroy", flags);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain(queue.id);
    expect(project.records()).toEqual(before);
    expect(project.cloud.writes).toEqual([]);
  });

  test("keeps an unfinished legacy bus beside completed queues in another region", async () => {
    await using project = await Project.create();
    const { east: foreign } = addClouds(project);
    await project.deploy(busAndQueues, ...flags);
    forgetTarget(project);
    const record = project.records().find(({ id }) => id.endsWith(":audit"))!;
    const name = String(record.output.Name);
    project.cloud.buses.delete(name);
    foreign.buses.add(name);
    project.setState(
      "notation/resource-state-v2",
      `inventory%3Adev:${record.id}`,
      {
        ...record,
        output: { Name: name },
        needsRead: true,
      },
    );
    const first = await run(project, "destroy", flags, { app: busAndQueues });
    expect(foreign.inventory()).toEqual(aBus);
    expect(project.records().map(({ id }) => id)).toContain(record.id);
    expect(first.code).toBe(1);
    expect(project.cloud.inventory()).toEqual([]);
    await project.ok(
      ["destroy", "--live", "--yes", ...other, "--confirm-target", east],
      { app: bus, env: inEast },
    );
    expect(foreign.inventory()).toEqual([]);
    expect(project.records()).toEqual([]);
  });

  test.each(["read", "interrupted", "legacy", "missing retired ARN"])(
    "destroys a retired bus separately from its %s replacement",
    async (state) => {
      await using project = await Project.create();
      const clouds = addClouds(project);
      await project.deploy(bus, ...flags);
      const [record] = project.records();
      const missingOld = state === "missing retired ARN";
      if (state === "legacy" || missingOld) forgetTarget(project);
      if (state === "interrupted" || state === "legacy") {
        record!.output = { Name: record!.output.Name };
        record!.needsRead = true;
      }
      clouds.east.buses.add("old");
      const old = {
        config: {},
        params: { Name: "old" },
        output: {
          Name: "old",
          Arn: missingOld
            ? undefined
            : "arn:aws:events:us-east-1:123456789012:event-bus/old",
        },
        dependsOn: [],
        retiredAt: new Date().toISOString(),
      };
      project.setState(
        "notation/resource-state-v2",
        `inventory%3Adev:${record!.id}`,
        {
          ...record,
          retired: [old],
        },
      );
      if (state === "legacy") {
        const before = project.records();
        for (const command of ["plan", "deploy"]) {
          const extra = command === "deploy" ? ["--no-drift-detection"] : [];
          const refused = await run(project, command, [...flags, ...extra], {
            env: inEast,
          });
          expect(refused.stderr).toContain(`--confirm-target ${east}`);
          expect(project.records()).toEqual(before);
        }
      }
      if (missingOld) {
        const before = project.records();
        const refused = await run(project, "destroy", flags);
        expect(project.records()).toEqual(before);
        expect(refused.stderr).toContain(`--confirm-target ${west}`);
      }
      if (state === "read") {
        const before = project.records();
        project.cloud.refuse = ({ name }) =>
          name === "events DeleteEventBus"
            ? {
                status: 403,
                body: JSON.stringify({
                  __type: "AccessDeniedException",
                  message: "delete refused",
                }),
              }
            : undefined;
        const refused = await run(project, "destroy", flags, { env: inEast });
        expect(refused.code).toBe(1);
        expect(project.records()).toEqual(before);
        expect(clouds.east.inventory()).toEqual(["bus old"]);
        expect(refused.stderr + refused.stdout).not.toContain("next deploy");
        project.cloud.refuse = undefined;
      }
      const target = missingOld ? ["--confirm-target", east] : [];
      const first = await run(project, "destroy", [...flags, ...target], {
        env: inEast,
      });
      expect(first.code).toBe(1);
      expect(clouds.east.inventory(), first.stderr).toEqual([]);
      expect(project.cloud.inventory()).toEqual(aBus);
      expect(project.records()[0]?.output).toEqual(record!.output);
      const confirmation = state === "legacy" ? ["--confirm-target", west] : [];
      await project.destroy(bus, ...other, ...confirmation);
      expect(project.cloud.inventory()).toEqual([]);
      expect(project.records()).toEqual([]);
    },
  );

  test("the other engine cannot recover an interrupted create in another region", async () => {
    await using project = await Project.create();
    addClouds(project);
    const stall = project.cloud.stall(1);
    await using first = project.start(
      ["deploy", "--live", "--no-compile", ...flags],
      { app: bus },
    );
    await stall.reached;
    first.signal("SIGKILL");
    stall.resume();
    await first.done;
    project.expireLease();
    const before = project.records();
    expect(before[0]?.lastOperation).toBe("creating");
    expect(project.cloud.inventory()).toEqual(aBus);
    for (const command of ["deploy", "destroy"]) {
      const result = await run(project, command, other, { env: inEast });
      expect(result.stderr).toContain("but AWS_REGION is us-east-1");
      expect(project.records()).toEqual(before);
    }
    await project.destroy(bus, ...other);
    expect(project.cloud.inventory()).toEqual([]);
  });

  test("rechecks a competing first deploy when STS is slow", async () => {
    await using project = await Project.create();
    const clouds = addClouds(project);
    const stall = project.cloud.stall(0);
    const args = ["deploy", "--live", "--no-compile"];
    await using first = project.start([...args, ...flags], { app: bus });
    await stall.reached;
    await using second = project.start([...args, ...other, "--json"], {
      app: bus,
      env: inEast,
    });
    try {
      // Both engines check the login before they take the lease.
      expect((await second.done).code).toBe(0);
    } finally {
      stall.resume();
    }
    const results = await Promise.all([first.done, second.done]);
    expect(results.map(({ code }) => code).sort()).toEqual([0, 2]);
    expect([...project.cloud.inventory(), ...clouds.east.inventory()]).toEqual(
      aBus,
    );
    expect(project.records()).toHaveLength(1);
    expect(savedTarget(project)).toMatchObject({ region: "us-east-1" });
    expect(project.holder()).toBeNull();
  });

  test.each(["AccessDeniedException", "ExpiredTokenException"])(
    "accepts temporary credentials and preserves state on %s after STS",
    async (reason) => {
      await using project = await Project.create();
      const token = "temporary-session-token";
      const env = { AWS_SESSION_TOKEN: token, CI: "true" };
      const tokens: unknown[] = [];
      project.cloud.routeTo = (_, request) => {
        tokens.push(request.headers["x-amz-security-token"]);
        return undefined;
      };
      await project.ok(["deploy", "--live", "--no-compile", ...flags], {
        app: bus,
        env,
      });
      const [before] = project.records();
      project.cloud.resetRequests();
      const result = await run(project, "plan", [...flags, "--json"], { env });
      expect(changes(planNodes(result.stdout))).toEqual([]);
      expect(
        requests(project).filter((name) => name.startsWith("sts ")),
      ).toHaveLength(1);
      project.cloud.refuse = ({ name }) =>
        name === "events DeleteEventBus"
          ? {
              status: 403,
              body: JSON.stringify({
                __type: reason,
                message: "the session cannot delete",
              }),
            }
          : undefined;
      const refused = await run(project, "destroy", flags, { env });
      expect(refused.code).toBe(1);
      // Blood reads the bus after the refusal, and finds it unchanged.
      expect(project.records()).toEqual([
        { ...before, pendingDelete: engine === "typescript" },
      ]);
      expect(project.cloud.inventory()).toEqual(aBus);
      expect(tokens.every((value) => value === token)).toBe(true);
      expect(
        JSON.stringify([refused, result, before, savedTarget(project)]),
      ).not.toContain(token);
    },
  );

  test("refuses another region and another account after one request", async () => {
    await using coordinator = await Coordinator.start();
    await using project = await Project.create(coordinator);
    const clouds = addClouds(project);
    await project.deploy(bus, ...other);
    const before = {
      records: project.records(),
      cloud: project.cloud.inventory(),
    };
    expect(before.cloud).toEqual(aBus);
    expect(savedTarget(project)).toEqual({
      accountId: "123456789012",
      region: "eu-west-2",
    });

    for (const command of commands) {
      project.cloud.resetRequests();
      const moved = await run(project, command, flags, { env: inEast });
      expect(moved.code, command).toBe(2);
      expect(moved.stderr).toContain(
        "inventory:dev is deployed to AWS account 123456789012 in eu-west-2, but AWS_REGION is us-east-1.",
      );
      expect(requests(project)).toEqual(["sts GetCallerIdentity"]);

      project.cloud.resetRequests();
      const strange = await run(project, command, flags, {
        env: inOtherAccount,
      });
      expect(strange.code, command).toBe(2);
      expect(strange.stderr).toContain(
        "but the current AWS credentials belong to account 999999999999.",
      );
      expect(requests(project)).toEqual(["sts GetCallerIdentity"]);
    }
    expect(project.records()).toEqual(before.records);
    expect(project.cloud.inventory()).toEqual(before.cloud);
    expect([...clouds.east.inventory(), ...clouds.other.inventory()]).toEqual(
      [],
    );
    expect(project.holder()).toBeNull();

    await project.destroy(bus, ...flags);
    expect(project.records()).toEqual([]);
    expect(project.cloud.inventory()).toEqual([]);
    expect(project.cloud.unknown).toEqual([]);
  });

  test("deploys in the right region after a first deploy failed in the wrong one", async () => {
    await using project = await Project.create();
    const { east: wrong } = addClouds(project);
    project.cloud.refuse = ({ name }) =>
      name === "events CreateEventBus"
        ? {
            status: 400,
            body: JSON.stringify({
              __type: "AccessDeniedException",
              message: "not authorized",
            }),
          }
        : undefined;
    const failed = await run(project, "deploy", flags, { env: inEast });
    expect(failed.code).toBe(1);
    expect(project.records()).toEqual([]);
    expect(savedTarget(project)).toMatchObject({ region: "us-east-1" });

    project.cloud.refuse = undefined;
    await project.deploy(bus, ...flags);
    expect(savedTarget(project)).toMatchObject({ region: "eu-west-2" });
    expect(project.cloud.inventory()).toEqual(aBus);
    expect(wrong.inventory()).toEqual([]);
  });

  test("destroys a split stage in one region at a time", async () => {
    await using project = await Project.create();
    const clouds = addClouds(project);
    await project.deploy(busAndQueues, ...flags);
    // A release without the check made the bus again in the other region.
    const record = project.records().find(({ id }) => id.endsWith(":audit"))!;
    clouds.east.buses.add(String(record.output.Name));
    project.setState(
      "notation/resource-state-v2",
      `inventory%3Adev:${record.id}`,
      {
        ...record,
        output: {
          ...record.output,
          Arn: String(record.output.Arn).replace("eu-west-2", "us-east-1"),
        },
      },
    );
    const app = { app: busAndQueues };
    const before = project.records();
    for (const command of ["plan", "deploy"]) {
      const result = await run(project, command, flags, app);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(
        `  ${west}: aws:sqs-queue:failed, aws:sqs-queue:jobs\n`,
      );
      expect(result.stderr).toContain(`  ${east}: ${record.id}\n`);
      expect(project.records()).toEqual(before);
    }

    const first = await run(project, "destroy", flags, app);
    expect(first.code).toBe(1);
    const partial = first.stderr + first.stdout;
    expect(partial).toContain(`${east}: ${record.id}\n`);
    expect(partial).not.toContain(`${west}:`);
    expect(project.records().map(({ id }) => id)).toEqual([record.id]);
    expect(project.cloud.inventory()).toEqual(aBus);
    expect(clouds.east.inventory()).toEqual(aBus);

    await project.ok(["destroy", "--live", "--yes", ...flags], {
      ...app,
      env: inEast,
    });
    expect(project.records()).toEqual([]);
    expect(clouds.east.inventory()).toEqual([]);
  });

  test("asks where an old record is, and remembers the answer", async () => {
    await using project = await Project.create();
    addClouds(project);
    await project.deploy(bus, ...flags);
    forgetArn(project);
    const before = project.records();
    for (const command of commands) {
      project.cloud.resetRequests();
      const result = await run(project, command, flags);
      expect(result.code, command).toBe(2);
      expect(result.stderr).toContain(`--confirm-target ${west}`);
      expect(requests(project)).toEqual(["sts GetCallerIdentity"]);
      const wrong = await run(project, command, [
        ...flags,
        "--confirm-target",
        east,
      ]);
      expect(wrong.code, command).toBe(2);
      expect(wrong.stderr).toContain(`--confirm-target is ${east}, but`);
      expect(project.records()).toEqual(before);
    }

    const confirmed = [...flags, `--confirm-target=${west}`];
    const plan = await run(project, "plan", [...confirmed, "--json"]);
    expect(changes(planNodes(plan.stdout))).toEqual([]);
    expect(savedTarget(project)).toBeNull();
    await project.deploy(bus, ...confirmed);
    expect(savedTarget(project)).toMatchObject({ region: "eu-west-2" });
    const moved = await run(project, "destroy", flags, { env: inEast });
    expect(moved.stderr).toContain("but AWS_REGION is us-east-1");
    await project.destroy(bus, ...flags);
    expect(project.cloud.inventory()).toEqual([]);
  });

  test("fills in the target of an older stage from its records", async () => {
    await using project = await Project.create();
    await project.deploy(busAndQueues, ...flags);
    forgetTarget(project);
    expect(changes(await project.plan(busAndQueues, ...flags))).toEqual([]);
    expect(savedTarget(project)).toBeNull();
    await project.deploy(busAndQueues, ...flags);
    expect(savedTarget(project)).toMatchObject({ region: "eu-west-2" });
  });

  test("stops when AWS doesn't say which account it is", async () => {
    await using project = await Project.create();
    await project.deploy(bus, ...flags);
    const before = project.records();
    project.cloud.refuse = ({ name }) =>
      name.startsWith("sts ") ? { status: 403, body: "<Error/>" } : undefined;
    for (const command of commands) {
      const result = await run(project, command, flags);
      expect(result.code, command).toBe(2);
      expect(project.records()).toEqual(before);
    }
    expect(project.cloud.inventory()).toEqual(aBus);
  });

  test("asks AWS for nothing without AWS resources", async () => {
    await using project = await Project.create();
    const app = "without=jobs without=audit without=mail without=photos";
    await project.deploy(app, ...flags);
    await project.plan(app, ...flags);
    await project.destroy(app, ...flags);
    expect(requests(project)).not.toContain("sts GetCallerIdentity");
    expect(savedTarget(project)).toBeUndefined();
  });

  test("R2 refuses replacement but destroy uses the saved account", async () => {
    await using project = await Project.create();
    const elsewhere = new FakeCloud();
    project.cloud.routeTo = (_, request) =>
      request.url?.startsWith("/client/v4/accounts/other/")
        ? elsewhere
        : undefined;
    const app = "without=jobs without=mail without=settings without=audit";
    await project.deploy(app, ...flags);
    const moved = { app, env: { CLOUDFLARE_ACCOUNT_ID: "other" } };
    const before = project.records();
    expect(project.cloud.inventory()).toEqual(["bucket inventory-photos"]);
    project.cloud.resetRequests();
    for (const command of ["plan", "deploy"]) {
      const result = await project.run([command, "--live", ...flags], moved);
      expect(result.code).toBe(2);
      expect(result.stderr).toContain("CLOUDFLARE_ACCOUNT_ID");
      expect(project.records()).toEqual(before);
      expect(project.cloud.writes).toEqual([]);
    }
    await project.ok(["destroy", "--live", "--yes", ...flags], moved);
    expect(project.records()).toEqual([]);
    expect(project.cloud.inventory()).toEqual([]);
    expect(elsewhere.inventory()).toEqual([]);
    expect([...project.cloud.unknown, ...elsewhere.unknown]).toEqual([]);
  });
});
