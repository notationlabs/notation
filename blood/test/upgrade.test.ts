import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { changes, engines, expectSettled, using } from "./helpers/checks";
import { cloudflareError } from "./helpers/cloud";
import { sleepAt, expectGone } from "./helpers/sleep";
import { Coordinator } from "./helpers/coordinator";
import { Project } from "./helpers/project";

let coordinator: Coordinator;
beforeAll(async () => {
  coordinator = await Coordinator.start();
});
afterAll(() => coordinator[Symbol.asyncDispose]());

// The fixtures are the non-null resource rows from v0.40.0 deployments of
// the inventory app. Only the state column was decoded for readability.
async function restore(project: Project, name: string) {
  const file = join(import.meta.dirname, "v0.40.0", name + ".json");
  const { rows, zip }: { rows: { state: unknown }[]; zip?: string } =
    JSON.parse(await readFile(file, "utf8"));
  await project.shared!.object.seed(
    rows.map((row) => ({ ...row, state: JSON.stringify(row.state) })),
  );
  if (zip) {
    await writeFile(
      join(project.dir, "sample.py.zip"),
      Buffer.from(zip, "base64"),
    );
  }
}

test.each(engines)(
  "%s cannot undo a takeover during a refused delete of a v0.40.0 key",
  async (engine) => {
    await using project = await Project.create(coordinator);
    const app =
      "without=jobs without=audit without=mail without=photos without=limit";
    const keys = new Map([["greeting", "hello"]]);
    project.cloud.namespaces.set("ns-1", { title: "inventory-settings", keys });
    await restore(project, "blood-kv");
    const name = "DELETE /storage/kv/namespaces/ns-1/values/greeting";
    project.cloud.refuse = (call) =>
      call.name === name ? cloudflareError(403, 1, "Not allowed") : undefined;
    await using sleeper = await sleepAt(
      project,
      { from: app, command: "destroy", app },
      engine,
      { name, occurrence: 1 },
    );
    expect(
      project.records().find((r) => r.id === "greeting")?.pendingDelete,
    ).toBe(true);
    project.cloud.refuse = undefined;
    await project.destroy(
      app,
      ...using(engine === "blood" ? "typescript" : "blood"),
    );
    const late = await sleeper.wake();
    expect(late.writes).toEqual([]);
    expect(late.cloudCalls).toEqual([]);
    expectGone(project);
  },
);

test("update and destroy a namespace deployed by v0.40.0 Blood", async () => {
  await using project = await Project.create(coordinator);
  const app =
    "without=jobs without=audit without=mail without=photos without=limit";
  const keys = new Map([["greeting", "hello"]]);
  project.cloud.namespaces.set("ns-1", { title: "inventory-settings", keys });
  await restore(project, "blood-kv");
  await expectSettled(project, app);

  const changed = app + " greeting=hola";
  await project.deploy(changed, ...using("typescript"));
  expect(project.cloud.writes).toEqual([
    "PUT /storage/kv/namespaces/ns-1/values/greeting",
  ]);
  expect(keys.get("greeting")).toBe("hola");
  await expectSettled(project, changed, ["blood"]);
  await project.destroy(changed, ...using("blood"));
  expect(project.cloud.inventory()).toEqual([]);
  expect(project.records()).toEqual([]);
});

test("finish a v0.40.0 TypeScript create without creating the bus again", async () => {
  await using project = await Project.create(coordinator);
  const app = "without=jobs without=mail without=settings without=photos";
  await restore(project, "typescript-bus");
  const [bus] = project.records();
  expect(bus?.needsRead).toBe(true);
  project.cloud.buses.add("inventory--dev--audit-21ef4ff0");
  // The record has only the name of the bus.
  const target = ["--confirm-target", "123456789012/eu-west-2"];
  await project.deploy(app, ...using("blood"), ...target);
  expect(project.cloud.writes).toEqual([]);
  await expectSettled(project, app, ["typescript"]);
});

test("keep the HMAC and scrypt revisions from v0.40.0 Blood", async () => {
  await using project = await Project.create(coordinator);
  await project.write(".env", "TOKEN='a # token'\n");
  await restore(project, "blood-tracked");
  const env = { PAYMENT: "synthetic-payment", NOTATION_TRACK_KEY: "demo-key" };
  for (const engine of engines) {
    const { stdout } = await project.ok(
      ["plan", "--live", "--json", ...using(engine)],
      {
        app: "tracked",
        env,
      },
    );
    const nodes = JSON.parse(stdout).nodes;
    expect(nodes).toHaveLength(3);
    expect(changes(nodes)).toEqual([]);
  }
});

test("keep the v0.40.0 TypeScript ZIP until its source changes", async () => {
  await using project = await Project.create(coordinator);
  await project.write("sample.py", "print(42)");
  await restore(project, "typescript-archive");
  const path = join(project.dir, "sample.py.zip");
  const bytes = await readFile(path);
  await project.ok(["compile"], { app: "archive" });
  expect(await readFile(path)).toEqual(bytes);
  for (const engine of engines) {
    expect(changes(await project.plan("archive", ...using(engine)))).toEqual(
      [],
    );
    await project.deploy("archive", ...using(engine));
    expect(await readFile(path)).toEqual(bytes);
  }
  await project.remove("sample.py.zip");
  for (const engine of engines) {
    expect(changes(await project.plan("archive", ...using(engine)))).toEqual([
      "drift-recreate archive",
    ]);
  }
  await project.deploy("archive");
  expect(await readFile(path)).not.toEqual(bytes);
  for (const engine of engines) {
    expect(changes(await project.plan("archive", ...using(engine)))).toEqual(
      [],
    );
  }
  await project.write("sample.py", "print(43)");
  expect(changes(await project.plan("archive"))).toEqual(["update archive"]);
  await project.destroy("archive");
  expect(await readFile(join(project.dir, "sample.py"), "utf8")).toBe(
    "print(43)",
  );
  await expect(readFile(path)).rejects.toMatchObject({ code: "ENOENT" });
});
