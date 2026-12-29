import { chmod, mkdir, readFile, truncate } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, test } from "vitest";
import { changes, engines, expectSettled, using } from "./helpers/checks";
import { Project, planNodes } from "./helpers/project";

const database = ".notation/workflows.db";
const commands = [
  ["plan", "--live"],
  ["deploy", "--live", "--no-compile"],
  ["destroy", "--live", "--yes"],
];

/** Every command stops with a message, and changes neither cloud nor state. */
async function expectRefused(
  project: Project,
  message: RegExp,
  runs = commands,
): Promise<void> {
  const file = join(project.dir, database);
  const before = await readFile(file).catch(() => undefined);
  project.cloud.resetRequests();
  for (const args of runs) {
    const { code, stderr } = await project.run(args);
    expect(code, args[0]).toBe(2);
    expect(stderr, args[0]).toMatch(message);
  }
  expect(project.cloud.writes).toEqual([]);
  expect(await readFile(file).catch(() => undefined)).toEqual(before);
}

function editRecord(
  project: Project,
  id: string,
  edit: (record: any) => unknown,
): void {
  const record = project.records().find((record) => record.id === id)!;
  project.setState(
    "notation/resource-state-v2",
    `inventory%3Adev:${id}`,
    edit(record),
  );
}

describe.concurrent("a damaged store", () => {
  test("a file that isn't a database", async () => {
    await using project = await Project.create();
    await project.write(
      database,
      "not a database, but longer than its header ".repeat(9),
    );
    await expectRefused(project, /workflows\.db.*not a SQLite 3 database/);
  });

  test("a database that was cut short", async () => {
    await using project = await Project.create();
    await project.deploy();
    await truncate(project.database, 5000);
    await expectRefused(project, /workflows\.db/);
  });

  test.each([
    ["is not JSON", () => "{", /not JSON/],
    [
      "has no params",
      ({ params: _, ...rest }: any) => rest,
      /record of cloudflare:queue:mail/,
    ],
    [
      "has a kind from a later version",
      (record: any) => ({ ...record, kind: "future" }),
      /mail has an unknown record kind/,
    ],
  ])("a record that %s", async (_, edit, message) => {
    await using project = await Project.create();
    await project.deploy();
    editRecord(project, "cloudflare:queue:mail", edit);
    await expectRefused(project, message);
  });

  test("a destroy keeps a resource whose type it doesn't know", async () => {
    await using project = await Project.create();
    await project.deploy();
    editRecord(project, "cloudflare:queue:mail", (record) => ({
      ...record,
      type: "cloudflare/future/Thing",
    }));
    const before = project.records();
    project.cloud.resetRequests();
    for (const args of commands.slice(0, 2)) {
      const { code, stderr } = await project.run(args);
      expect(code).toBe(2);
      expect(stderr).toContain("mail is deployed as cloudflare/future/Thing");
    }
    expect(project.cloud.writes).toEqual([]);
    expect(project.records()).toEqual(before);
    const { stdout } = await project.ok(["destroy", "--live", "--yes"]);
    expect(stdout).toContain("Left in place");
    expect(project.records().map(({ id }) => id)).toEqual([
      "cloudflare:queue:mail",
    ]);
    expect(project.cloud.queues.size).toBe(1);
  });

  test("a deployment hold that isn't readable", async () => {
    await using project = await Project.create();
    await project.deploy();
    project.setState("notation/deployment-hold", "inventory:dev", "{");
    await expectRefused(project, /workflows\.db/, commands.slice(1));
  });

  test("a directory in the place of the database", async () => {
    await using project = await Project.create();
    await mkdir(project.database);
    await expectRefused(project, /workflows\.db/);
  });

  // Root can write to any directory.
  test.skipIf(process.getuid?.() === 0)(
    "a directory that can't be written",
    async () => {
      await using project = await Project.create();
      const file = join(project.dir, "locked/state.db");
      await mkdir(join(project.dir, "locked"));
      await chmod(join(project.dir, "locked"), 0o500);
      const { code, stderr } = await project.run(commands[1]!, {
        env: { NOTATION_DATABASE_PATH: file },
      });
      expect(code).toBe(2);
      expect(stderr).toContain("locked/state.db");
      expect(project.cloud.writes).toEqual([]);
    },
  );

  test("a full record of a deploy survives a failed one", async () => {
    await using project = await Project.create();
    const { cloud } = project;
    await project.deploy();
    cloud.refuse = ({ name }) =>
      name === "PUT /queues/" + [...cloud.queues.keys()][0]
        ? {
            status: 403,
            body: '{"errors":[{"code":1,"message":"Not allowed"}]}',
          }
        : undefined;
    const app = "delay=5 visibility=60";
    const failed = await project.run(commands[1]!, { app });
    expect(failed.code).toBe(1);
    expect(failed.stdout).toContain("mail  update failed");
    expect(failed.stdout).toContain("Not allowed");
    expect(project.holder()).toBeNull();
    cloud.refuse = undefined;
    await project.deploy(app);
    await expectSettled(project, app);
  });
});

describe.concurrent("a store that others use", () => {
  test.each(engines)(
    "keeps driver fields across a failed update with %s and a retry with the other engine",
    async (engine) => {
      await using project = await Project.create();
      const other = engine === "blood" ? "typescript" : "blood";
      await project.deploy("", ...using(other));

      const id = "aws:sqs-queue:jobs";
      const jobs = () => project.records().find((record) => record.id === id)!;
      const missing = { $type: "undefined" };
      const date = { $type: "date", value: "2026-01-01T00:00:00.000Z" };
      const driver = {
        missing,
        counter: { $type: "bigint", value: "9007199254740993" },
        order: {
          $type: "map",
          entries: [
            [date, missing],
            ["next", 1],
          ],
        },
        seen: { $type: "set", values: [2, 1, missing] },
        error: {
          $type: "error",
          name: "Error",
          message: "lost",
          cause: missing,
        },
        literal: { $type: "object", value: { $type: "undefined", missing } },
      };
      const retired = {
        config: {},
        params: {},
        output: { QueueUrl: jobs().output.QueueUrl + "-old", driver },
        dependsOn: [],
        retiredAt: date.value,
        owner: "old",
      };
      editRecord(project, id, (record) => ({
        ...record,
        driver,
        owner: "current",
        retired: [retired],
      }));

      project.cloud.refuse = ({ name }) =>
        name === "sqs SetQueueAttributes"
          ? {
              status: 403,
              body: '{"__type":"AccessDenied","message":"denied"}',
            }
          : undefined;
      const app = "visibility=60";
      const failed = await project.run(
        [...commands[1]!, "--yes", ...using(engine)],
        { app },
      );
      expect(failed.code, failed.stderr).toBe(1);
      expect(jobs().pendingUpdate).toBeDefined();
      expect(jobs()).toMatchObject({
        driver,
        owner: "current",
        retired: [retired],
      });

      project.cloud.refuse = undefined;
      await project.deploy(app, ...using(other));
      expect(jobs()).toMatchObject({
        driver,
        owner: "current",
        lastOperation: "update",
      });
      await expectSettled(project, app);
    },
  );

  test.each([
    ["an empty file", undefined],
    [
      "the database of another program",
      "CREATE TABLE notes (text); INSERT INTO notes VALUES ('keep')",
    ],
  ])("%s", async (_, sql) => {
    await using project = await Project.create();
    await project.write(database, "");
    if (sql) {
      using db = new DatabaseSync(project.database);
      db.exec(sql);
    }
    expect(changes(await project.plan())).toHaveLength(8);
    await project.deploy();
    await expectSettled(project);
    if (sql) {
      using db = new DatabaseSync(project.database);
      expect(db.prepare("SELECT text FROM notes").all()).toEqual([
        { text: "keep" },
      ]);
    }
  });

  test.each(engines)(
    "other apps, and stages with a similar name, with the %s engine",
    async (engine) => {
      await using project = await Project.create();
      const names = (name: string) =>
        `title=${name} mail=${name} photos=${name}`;
      await project.deploy("", ...using(engine));
      const own = project.cloud.inventory();
      await project.deploy(
        names("dev-2"),
        "--stage",
        "dev-2",
        ...using(engine),
      );
      await project.deploy(
        `app=inventory-2 ${names("app-2")}`,
        ...using(engine),
      );

      await project.destroy(
        names("dev-2"),
        "--stage",
        "dev-2",
        ...using(engine),
      );
      await project.destroy(
        `app=inventory-2 ${names("app-2")}`,
        ...using(engine),
      );
      expect(project.cloud.inventory()).toEqual(own);
      await expectSettled(project);
    },
  );

  test("NOTATION_DATABASE_PATH is relative to the caller's directory", async () => {
    await using project = await Project.create();
    const cwd = join(project.dir, "nested");
    await mkdir(cwd);
    const env = { NOTATION_DATABASE_PATH: "own.db" };
    await project.ok(commands[1]!, { cwd, env });
    using db = new DatabaseSync(join(cwd, "own.db"));
    expect(db.prepare("SELECT * FROM stores").all()).not.toEqual([]);
    const { stdout } = await project.ok(["plan", "--live", "--json"], {
      env: { NOTATION_DATABASE_PATH: "nested/own.db" },
    });
    expect(changes(planNodes(stdout))).toEqual([]);
  });
});

describe.concurrent("the state of the local preview", () => {
  const file = ".notation/fake/inventory--dev.json";

  test.each([
    ["is empty", ""],
    ["was cut short", '{"resources":[{"id":"cloudflare:queue:mail"'],
    ["is other JSON", "[]"],
  ])("a file that %s", async (_, text) => {
    await using project = await Project.create();
    await project.write(file, text);
    for (const command of ["plan", "deploy", "destroy"]) {
      const { code, stderr } = await project.run([command]);
      expect(code, command).toBe(2);
      expect(stderr, command).toContain(`could not read the state in ${file}`);
    }
    expect(await readFile(join(project.dir, file), "utf8")).toBe(text);
    // The failed commands left no lock.
    await project.remove(file);
    await project.ok(["deploy"]);
  });

  test("a half-written copy from a killed deploy is ignored", async () => {
    await using project = await Project.create();
    await project.ok(["deploy"]);
    const before = await project.fakeState();
    await project.write(`${file}.new`, '{"resources":[');
    const { stdout } = await project.ok(["plan", "--json"]);
    expect(changes(planNodes(stdout))).toEqual([]);
    await project.ok(["deploy"]);
    expect(await project.fakeState()).toEqual(before);
  });
});
