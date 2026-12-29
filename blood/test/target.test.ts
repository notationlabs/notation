import { describe, expect, test } from "vitest";
import { changes, engines, recordedInventory, using } from "./helpers/checks";
import { FakeCloud } from "./helpers/cloud";
import { Coordinator } from "./helpers/coordinator";
import { Project } from "./helpers/project";

const bus = "without=jobs without=mail without=settings without=photos";
const eastRegion = { AWS_REGION: "us-east-1" };
const eastHost = "events.us-east-1.amazonaws.com";

describe.each(engines)("%s", (engine) => {
  const flags = using(engine);

  test("changing AWS_REGION leaves an untracked bus after destroy", async () => {
    await using project = await Project.create();
    const west = project.cloud;
    const east = new FakeCloud();
    west.routeTo = (host) => (host === eastHost ? east : undefined);
    await project.deploy(bus, ...flags);
    const original = west.inventory();
    expect(original).toEqual([expect.stringMatching(/^bus /)]);
    expect(recordedInventory(project.records())).toEqual(original);
    expect(project.records()[0]?.output.Arn).toContain(":eu-west-2:");
    expect(changes(await project.plan(bus, ...flags))).toEqual([]);

    const moved = { app: bus, env: eastRegion };
    const plan = await project.ok(
      ["plan", "--live", "--json", ...flags],
      moved,
    );
    expect(changes(JSON.parse(plan.stdout).nodes)).toEqual([
      "drift-recreate eventbridge-bus:audit",
    ]);
    expect(east.inventory()).toEqual([]);
    await project.ok(["deploy", "--live", "--no-compile", ...flags], moved);
    expect(west.inventory()).toEqual(original);
    expect(east.inventory()).toEqual(original);
    expect(recordedInventory(project.records())).toEqual(original);
    expect(project.records()[0]?.output.Arn).toContain(":us-east-1:");

    await project.ok(["destroy", "--live", ...flags], moved);
    expect(project.records()).toEqual([]);
    expect(east.inventory()).toEqual([]);
    expect(west.inventory()).toEqual(original);
    expect([...west.unknown, ...east.unknown]).toEqual([]);
  });

  test.each([
    ["region", eastRegion],
    ["account", { AWS_ACCESS_KEY_ID: "other" }],
  ] as const)(
    "destroy in another AWS %s forgets the other engine's bus",
    async (_, env) => {
      await using coordinator = await Coordinator.start();
      await using project = await Project.create(coordinator);
      const other = new FakeCloud();
      project.cloud.routeTo = (host, request) =>
        host === eastHost ||
        request.headers.authorization?.includes("Credential=other/")
          ? other
          : undefined;
      await project.deploy(
        bus,
        ...using(engine === "blood" ? "typescript" : "blood"),
      );
      const original = project.cloud.inventory();
      expect(original).toEqual([expect.stringMatching(/^bus /)]);
      expect(recordedInventory(project.records())).toEqual(original);

      project.cloud.resetRequests();
      await project.ok(["destroy", "--live", ...flags], { app: bus, env });
      expect(project.cloud.writes).toEqual(["events DeleteEventBus"]);
      expect(project.records()).toEqual([]);
      expect(project.cloud.inventory()).toEqual(original);
      expect([...project.cloud.unknown, ...other.unknown]).toEqual([]);
    },
  );

  test("R2 refuses replacement but destroy uses the saved account", async () => {
    await using project = await Project.create();
    const other = new FakeCloud();
    project.cloud.routeTo = (_, request) =>
      request.url?.startsWith("/client/v4/accounts/other/") ? other : undefined;
    const app = "without=jobs without=mail without=settings without=audit";
    await project.deploy(app, ...flags);
    const moved = { app, env: { CLOUDFLARE_ACCOUNT_ID: "other" } };
    const before = project.records();
    expect(project.cloud.inventory()).toEqual(["bucket inventory-photos"]);
    project.cloud.resetRequests();
    for (const command of ["plan", "deploy"]) {
      const result = await project.run([command, "--live", ...flags], moved);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("CLOUDFLARE_ACCOUNT_ID");
      expect(project.records()).toEqual(before);
      expect(project.cloud.writes).toEqual([]);
    }
    await project.ok(["destroy", "--live", ...flags], moved);
    expect(project.records()).toEqual([]);
    expect(project.cloud.inventory()).toEqual([]);
    expect(other.inventory()).toEqual([]);
    expect([...project.cloud.unknown, ...other.unknown]).toEqual([]);
  });
});
