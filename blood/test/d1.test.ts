import { expect, test } from "vitest";
import { engines, expectSettled, using } from "./helpers/checks";
import { Project } from "./helpers/project";

test.each(engines)(
  "switch engines after creating D1 with %s",
  async (first) => {
    await using project = await Project.create();
    const { cloud } = project;
    const second = first === "blood" ? "typescript" : "blood";
    const plan = await project.plan("d1 eu weur", ...using(first));
    const database = plan.find(
      (node) => node.id === "cloudflare:d1-database:orders",
    );
    expect(database?.params.PrimaryLocationHint).toBe("weur");
    await project.deploy("d1 eu weur", ...using(first));
    expect(
      project.records().find((row) => row.id === database!.id)?.params,
    ).not.toHaveProperty("PrimaryLocationHint");
    await expectSettled(project, "d1 eu");
    const [db] = cloud.databases.values();
    expect(db!.jurisdiction).toBe("eu");
    expect(cloud.databaseTags.get(db!.uuid)).toEqual({ team: "shop" });

    const changed = "d1 eu replicas team=platform";
    await project.deploy(changed, ...using(second));
    await expectSettled(project, changed);
    expect(db!.read_replication.mode).toBe("auto");
    expect(cloud.databaseTags.get(db!.uuid)).toEqual({ team: "platform" });

    // A restore can change the name while keeping the ID and data.
    db!.name = "restored";
    cloud.databaseTags.set(db!.uuid, { extra: "drift" });
    db!.read_replication.mode = "disabled";
    await project.deploy(changed, ...using(first));
    await expectSettled(project, changed);
    expect(db!.read_replication.mode).toBe("auto");
    expect(cloud.databaseTags.get(db!.uuid)).toEqual({ team: "platform" });

    await project.deploy("d1 eu", ...using(second));
    expect(db!.read_replication.mode).toBe("disabled");
    expect(cloud.databases.has(db!.uuid)).toBe(true);
    const destroy = ["destroy", "--live", "--json"];
    const preview = await project.run([...destroy, ...using(second)], {
      app: "d1 eu",
    });
    expect(preview.code, preview.stderr).toBe(3);
    const review = JSON.parse(preview.stdout.trim().split("\n").at(-1)!);
    expect(review).toMatchObject({
      event: "approval.required",
      deletes: expect.arrayContaining([
        expect.objectContaining({
          id: "cloudflare:d1-database:orders",
          data: "tables and data",
        }),
        expect.objectContaining({
          id: "cloudflare:d1-database-tags:tags:orders",
          data: false,
        }),
      ]),
    });
    expect(cloud.databases.has(db!.uuid)).toBe(true);
    await project.ok([...destroy, "--approve", review.code, ...using(first)], {
      app: "d1 eu",
    });
    expect(cloud.writes.slice(-2)).toEqual([
      "DELETE /tags",
      `DELETE /d1/database/${db!.uuid}`,
    ]);
    expect(cloud.inventory()).toEqual([]);
  },
);

test("D1 replacement protects the data and moves the tags to the new ID", async () => {
  await using project = await Project.create();
  const { cloud } = project;
  await project.deploy("d1");
  const [id] = cloud.databases.keys();
  const replace = ["--replace", "cloudflare:d1-database:orders"];
  await expect(project.plan("d1 eu")).rejects.toThrow(/Jurisdiction/);
  await expect(project.plan("d1 database=renamed")).rejects.toThrow(
    /DatabaseName/,
  );
  await expect(project.plan("d1", ...replace)).rejects.toThrow(
    /override-loss-protection/,
  );
  const override = [
    "--override-loss-protection",
    "cloudflare:d1-database:orders",
  ];
  const plan = await project.plan(
    "d1",
    ...using("typescript"),
    ...replace,
    ...override,
  );
  const replacement = plan.find(
    (node) => node.id === "cloudflare:d1-database:orders",
  )!;
  expect(replacement.deletes).toBe("tables and data");
  const hash = replacement.instanceHash;
  cloud.resetRequests();
  await project.deploy(
    "d1",
    "--replace",
    `cloudflare:d1-database:orders@${hash}`,
    ...override,
  );
  expect(cloud.writes).toEqual([
    "DELETE /tags",
    `DELETE /d1/database/${id}`,
    "POST /d1/database",
    "PUT /tags",
  ]);
  expect(cloud.databaseTags.has(id!)).toBe(false);
  await expectSettled(project, "d1");
});

test("two D1 tag declarations cannot both claim the same database", async () => {
  await using project = await Project.create();
  const { cloud } = project;
  cloud.delay = 10;
  await expect(
    project.deploy("d1 duplicate", "--concurrency", "4"),
  ).rejects.toThrow(/already has tags/);
  expect(cloud.writes).toEqual(["POST /d1/database", "PUT /tags"]);
  expect(cloud.databaseTags.size).toBe(1);
});

test("a missing database gets a new ID and its old tags are removed", async () => {
  await using project = await Project.create();
  const { cloud } = project;
  await project.deploy("d1", ...using("typescript"));
  const [old] = cloud.databases.keys();
  cloud.databases.clear();
  await project.deploy("d1");
  expect(cloud.databaseTags.has(old!)).toBe(false);
  expect(cloud.databaseTags.size).toBe(1);
  await expectSettled(project, "d1");
});

test("deploy refuses an existing database and preserves tags set outside Notation", async () => {
  await using project = await Project.create();
  const { cloud } = project;
  const uuid = "01234567-89ab-cdef-0123-456789abcdef";
  cloud.databases.set(uuid, {
    uuid,
    name: "inventory-orders",
    read_replication: { mode: "disabled" },
  });
  await expect(project.deploy("d1")).rejects.toThrow(
    /already has a D1 database/,
  );
  expect(cloud.writes).toEqual([]);
  expect(project.records()).toEqual([]);

  await project.deploy("d1 database=ours without=tags");
  const ours = [...cloud.databases.keys()].find((id) => id !== uuid)!;
  cloud.databaseTags.set(ours, { team: "external" });
  await expect(project.deploy("d1 database=ours")).rejects.toThrow(
    /already has tags/,
  );
  await project.destroy(
    "d1 database=ours without=tags",
    ...using("typescript"),
  );
  expect(cloud.databases.has(uuid)).toBe(true);
  expect(cloud.databaseTags.get(ours)).toEqual({ team: "external" });
});
