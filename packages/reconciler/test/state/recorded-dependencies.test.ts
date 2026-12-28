import {
  resource,
  type BaseResource,
  type ResourceType,
} from "../helpers/resources";
import { describe, expect, it, vi } from "vitest";
import * as durable from "../../src/durable";
import type { ReconcilerEvent } from "../../src/events";
import { createResourceRegistry } from "../../src/resource-registry";
import { defineWorld } from "../helpers/fake-cloud";
import { createRuntime } from "../helpers/deployment-runtime";
import { removeEdges } from "../helpers/state-records";
import { createRuntime as createCredentialsRuntime } from "../helpers/in-memory-runtime";

describe("dependency edges in state", () => {
  function defineRecorded(type: string, deleted: string[]) {
    return resource({
      type: type as ResourceType,
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        delete: async () => void deleted.push(type),
      });
  }

  it("records each resource's dependencies, sorted", async () => {
    const Recorded = defineRecorded("test/durable/recorded", []);
    const zip = new Recorded("zip");
    const role = new Recorded("role");
    const fn = new Recorded("fn", { dependencies: { zip, role, again: role } });
    const runtime = createRuntime([zip, role, fn], "edges-recorded");

    await runtime.run("deploy-1");

    expect(await runtime.state.get("fn")).toMatchObject({
      dependsOn: ["role", "zip"],
    });
    expect(await runtime.state.get("role")).toMatchObject({ dependsOn: [] });
    runtime.close();
  });

  it("rewrites only the edges of a resource whose edges changed", async () => {
    const updateSpy = vi.fn(async () => undefined);
    const Recorded = resource({
      type: "test/durable/rewired",
      deletes: false,
      provider: "test",
    })
      .defineSchema({})
      .defineOperations({
        create: async () => undefined,
        update: updateSpy,
        delete: async () => undefined,
      });
    const first = new Recorded("first");
    const second = new Recorded("second");
    const resources: BaseResource[] = [
      first,
      second,
      new Recorded("dependent", { dependencies: { first } }),
    ];
    const runtime = createRuntime(resources, "edges-rewritten");

    await runtime.run("deploy-1");
    const before = await runtime.state.get("dependent");

    resources[2] = new Recorded("dependent", { dependencies: { second } });
    await runtime.run("deploy-2");
    const after = await runtime.state.get("dependent");

    expect(updateSpy).not.toHaveBeenCalled();
    expect(after).toEqual({
      ...before,
      version: before!.version + 1,
      dependsOn: ["second"],
    });
    runtime.close();
  });

  it("rewrites the provider package of a resource whose class moved package", async () => {
    const updateSpy = vi.fn(async () => undefined);
    const define = (provider: string) =>
      resource({ type: "test/durable/moved", deletes: false, provider })
        .defineSchema({})
        .defineOperations({
          create: async () => undefined,
          update: updateSpy,
          delete: async () => undefined,
        });
    const resources: BaseResource[] = [new (define("@acme/old"))("moved")];
    const runtime = createRuntime(resources, "provider-rewritten");

    await runtime.run("deploy-1");
    resources[0] = new (define("@acme/new"))("moved");
    await runtime.run("deploy-2");

    expect(updateSpy).not.toHaveBeenCalled();
    expect(await runtime.state.get("moved")).toMatchObject({
      provider: "@acme/new",
      version: 3,
    });
    runtime.close();
  });

  it("leaves a record whose edges are unchanged as it is", async () => {
    const Recorded = defineRecorded("test/durable/unchanged", []);
    const role = new Recorded("role");
    const fn = new Recorded("fn", { dependencies: { role } });
    const runtime = createRuntime([role, fn], "edges-unchanged");

    await runtime.run("deploy-1");
    await runtime.run("deploy-2");

    expect(await runtime.state.get("fn")).toMatchObject({ version: 2 });
    runtime.close();
  });

  it("does not rewrite edges in a dry run", async () => {
    const Recorded = defineRecorded("test/durable/dry-edges", []);
    const role = new Recorded("role");
    const resources: BaseResource[] = [role, new Recorded("fn")];
    const options: { dryRun?: boolean } = {};
    const runtime = createRuntime(resources, "edges-dry-run", options);

    await runtime.run("deploy-1");
    resources[1] = new Recorded("fn", { dependencies: { role } });
    options.dryRun = true;
    await runtime.run("deploy-2");

    expect(await runtime.state.get("fn")).toMatchObject({
      version: 2,
      dependsOn: [],
    });
    runtime.close();
  });

  it("writes the edges of a record that predates them on the next deploy", async () => {
    const Recorded = defineRecorded("test/durable/legacy-edges", []);
    const role = new Recorded("role");
    const fn = new Recorded("fn", { dependencies: { role } });
    const runtime = createRuntime([role, fn], "edges-legacy");

    await runtime.run("deploy-1");
    removeEdges(runtime, "fn");
    expect(await runtime.state.get("fn")).not.toHaveProperty("dependsOn");

    await runtime.run("deploy-2");

    expect(await runtime.state.get("fn")).toMatchObject({
      dependsOn: ["role"],
    });
    runtime.close();
  });

  it("deletes orphans in reverse dependency order, whatever order state lists them in", async () => {
    const deleted: string[] = [];
    const Role = defineRecorded("test/durable/role", deleted);
    const Attachment = defineRecorded("test/durable/attachment", deleted);
    const Fn = defineRecorded("test/durable/fn", deleted);
    const LogGroup = defineRecorded("test/durable/log-group", deleted);
    // State lists records by ID, so the role comes before what depends on it.
    const role = new Role("a-role");
    const fn = new Fn("b-fn", { dependencies: { role } });
    const resources: BaseResource[] = [
      role,
      new Attachment("c-attachment", { dependencies: { role } }),
      fn,
      new LogGroup("d-log-group", { dependencies: { fn } }),
    ];
    const runtime = createRuntime(resources, "orphan-order", {
      registry: createResourceRegistry([Role, Attachment, Fn, LogGroup]),
    });

    await runtime.run("deploy-1");
    resources.length = 0;
    await runtime.run("deploy-2");

    // The attachment does not depend on the function or the log group, so
    // its delete runs alongside theirs.
    const position = (type: string) => deleted.indexOf(`test/durable/${type}`);
    expect(deleted).toHaveLength(4);
    expect(position("log-group")).toBeLessThan(position("fn"));
    expect(position("fn")).toBeLessThan(position("role"));
    expect(position("attachment")).toBeLessThan(position("role"));
    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
  });

  it("ignores an edge to a resource that is no longer in state", async () => {
    const deleted: string[] = [];
    const Role = defineRecorded("test/durable/lost-role", deleted);
    const Fn = defineRecorded("test/durable/lost-fn", deleted);
    const role = new Role("role");
    const resources: BaseResource[] = [
      role,
      new Fn("fn", { dependencies: { role } }),
    ];
    const runtime = createRuntime(resources, "orphan-lost-edge", {
      registry: createResourceRegistry([Role, Fn]),
    });

    await runtime.run("deploy-1");
    await runtime.storeClient.deleteStore({
      definition: durable.resourceStateStore,
      id: runtime.state.storeId("role"),
    });
    resources.length = 0;
    await runtime.run("deploy-2");

    expect(deleted).toEqual(["test/durable/lost-fn"]);
    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
  });

  it("keeps the dependencies of an orphan it cannot delete, and names them", async () => {
    const deleted: string[] = [];
    const events: ReconcilerEvent[] = [];
    const Role = defineRecorded("test/durable/kept-role", deleted);
    const Fn = defineRecorded("test/durable/kept-fn", deleted);
    const Unregistered = defineRecorded("test/durable/unregistered", deleted);
    const Other = defineRecorded("test/durable/other", deleted);
    const role = new Role("role");
    const fn = new Fn("fn", { dependencies: { role } });
    const resources: BaseResource[] = [
      role,
      fn,
      new Unregistered("attachment", { dependencies: { fn } }),
      new Other("other"),
    ];
    const runtime = createRuntime(resources, "orphan-kept", {
      registry: createResourceRegistry([Role, Fn, Other]),
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources.length = 0;
    await runtime.run("deploy-2");

    expect(deleted).toEqual(["test/durable/other"]);
    expect(
      events.filter(
        (event) => event.event === "reconciler.orphan-deletion.skipped",
      ),
    ).toEqual([
      expect.objectContaining({
        resourceId: "attachment",
        keptDependencies: ["fn", "role"],
      }),
    ]);
    expect((await runtime.state.values()).map((node) => node.id)).toEqual(
      expect.arrayContaining(["attachment", "fn", "role"]),
    );
    runtime.close();
  });

  // The sweep takes the records of a cycle in storage order, so the order
  // puts each member before the other in one of the cases.
  it.each([
    { missing: "a", other: "b" },
    { missing: "b", other: "a" },
  ])(
    "keeps the dependencies of an orphan it cannot delete that is in a cycle, when $missing has no class",
    async ({ missing, other }) => {
      const use = (id: string) => ({ id, key: false });
      const code = [
        { id: "tail", type: "Tail", deps: [] },
        { id: "a", type: "A", deps: [use("b"), use("tail")] },
        { id: "b", type: "B", deps: [use("a"), use("tail")] },
        { id: "free", type: "Free", deps: [] },
        { id: "user", type: "Free", deps: [use("a")] },
      ];
      for (const command of ["deploy", "destroy"] as const) {
        const world = defineWorld({
          A: { blocks: [] },
          B: { blocks: [] },
          Tail: { blocks: [] },
          Free: { blocks: [] },
        });
        const runtime = createCredentialsRuntime({ registry: world.registry });
        await runtime.deploy("old", world.declare(code, {}));
        world.registry.delete(
          `test/apply-graph/${missing.toUpperCase()}` as ResourceType,
        );
        await runtime[command]("remove", []);

        expect([...world.live.keys()].sort()).toEqual(["a", "b", "tail"]);
        expect(
          (await runtime.state.values()).map((node) => node.id).sort(),
        ).toEqual(["a", "b", "tail"]);
        expect(
          runtime.events.filter(
            (event) => event.event === "reconciler.orphan-deletion.skipped",
          ),
        ).toEqual([
          expect.objectContaining({
            resourceId: missing,
            keptDependencies: [other, "tail"],
          }),
        ]);
        runtime.close();
      }
    },
  );

  it("names a shared dependency in the warning of every orphan that keeps it", async () => {
    const deleted: string[] = [];
    const events: ReconcilerEvent[] = [];
    const Role = defineRecorded("test/durable/shared-role", deleted);
    const Unregistered = defineRecorded("test/durable/shared-skip", deleted);
    const role = new Role("role");
    const resources: BaseResource[] = [
      role,
      new Unregistered("first", { dependencies: { role } }),
      new Unregistered("second", { dependencies: { role } }),
    ];
    const runtime = createRuntime(resources, "orphan-shared-kept", {
      registry: createResourceRegistry([Role]),
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources.length = 0;
    await runtime.run("deploy-2");

    expect(deleted).toEqual([]);
    expect(
      events.filter(
        (event) => event.event === "reconciler.orphan-deletion.skipped",
      ),
    ).toEqual([
      expect.objectContaining({
        resourceId: "first",
        keptDependencies: ["role"],
      }),
      expect.objectContaining({
        resourceId: "second",
        keptDependencies: ["role"],
      }),
    ]);
    runtime.close();
  });

  it("warns for an unregistered orphan that another skipped orphan keeps", async () => {
    const events: ReconcilerEvent[] = [];
    const Unregistered = defineRecorded("test/durable/chained-skip", []);
    const inner = new Unregistered("inner");
    const resources: BaseResource[] = [
      inner,
      new Unregistered("outer", { dependencies: { inner } }),
    ];
    const runtime = createRuntime(resources, "orphan-chained-kept", {
      registry: createResourceRegistry([]),
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources.length = 0;
    await runtime.run("deploy-2");

    expect(
      events.filter(
        (event) => event.event === "reconciler.orphan-deletion.skipped",
      ),
    ).toEqual([
      expect.objectContaining({
        resourceId: "outer",
        keptDependencies: ["inner"],
      }),
      expect.objectContaining({ resourceId: "inner", keptDependencies: [] }),
    ]);
    runtime.close();
  });

  it("destroys an orphan before the desired resource it depends on", async () => {
    const deleted: string[] = [];
    const Role = defineRecorded("test/durable/destroy-role", deleted);
    const Attachment = defineRecorded(
      "test/durable/destroy-attachment",
      deleted,
    );
    const role = new Role("role");
    const resources: BaseResource[] = [
      role,
      new Attachment("attachment", { dependencies: { role } }),
    ];
    const runtime = createRuntime(resources, "destroy-orphan-first", {
      registry: createResourceRegistry([Role, Attachment]),
    });

    await runtime.run("deploy-1");
    resources.length = 1;
    await runtime.destroy("destroy-1");

    expect(deleted).toEqual([
      "test/durable/destroy-attachment",
      "test/durable/destroy-role",
    ]);
    expect(await runtime.state.values()).toHaveLength(0);
    runtime.close();
  });

  it("keeps the desired resources an unregistered orphan depends on through destroy", async () => {
    const deleted: string[] = [];
    const events: ReconcilerEvent[] = [];
    const Policy = defineRecorded("test/durable/kept-policy", deleted);
    const Role = defineRecorded("test/durable/kept-desired-role", deleted);
    const Fn = defineRecorded("test/durable/kept-desired-fn", deleted);
    const Unregistered = defineRecorded(
      "test/durable/kept-attachment",
      deleted,
    );
    const policy = new Policy("policy");
    const role = new Role("role", { dependencies: { policy } });
    const resources: BaseResource[] = [
      policy,
      role,
      new Fn("fn", { dependencies: { role } }),
      new Unregistered("attachment", { dependencies: { role } }),
    ];
    const runtime = createRuntime(resources, "destroy-kept-desired", {
      registry: createResourceRegistry([Policy, Role, Fn]),
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources.length = 3;
    await runtime.destroy("destroy-1");

    expect(deleted).toEqual(["test/durable/kept-desired-fn"]);
    expect(
      events.filter(
        (event) => event.event === "reconciler.orphan-deletion.skipped",
      ),
    ).toEqual([
      expect.objectContaining({
        workflow: "destroy",
        resourceId: "attachment",
        keptDependencies: ["policy", "role"],
      }),
    ]);
    expect(
      (await runtime.state.values()).map((node) => node.id).sort(),
    ).toEqual(["attachment", "policy", "role"]);
    runtime.close();
  });

  it("names only orphans as kept in deploy, which deletes no desired resource", async () => {
    const events: ReconcilerEvent[] = [];
    const Role = defineRecorded("test/durable/deploy-desired-role", []);
    const Unregistered = defineRecorded("test/durable/deploy-attachment", []);
    const role = new Role("role");
    const resources: BaseResource[] = [
      role,
      new Unregistered("attachment", { dependencies: { role } }),
    ];
    const runtime = createRuntime(resources, "deploy-kept-desired", {
      registry: createResourceRegistry([Role]),
      emit: (event) => void events.push(event),
    });

    await runtime.run("deploy-1");
    resources.length = 1;
    await runtime.run("deploy-2");

    expect(
      events.filter(
        (event) => event.event === "reconciler.orphan-deletion.skipped",
      ),
    ).toEqual([
      expect.objectContaining({
        workflow: "deploy",
        resourceId: "attachment",
        keptDependencies: [],
      }),
    ]);
    runtime.close();
  });
});
