import {
  resource,
  ResourceOperationPendingError,
  stateless,
} from "@notation/resource";
import { expect, it } from "vitest";
import { string } from "valibot";
import {
  deployApp,
  destroyApp,
  deployStatelessApp,
  NodeDurableRuntime,
  type ReconcilerEvent,
} from "src/provisioner";

const project = { app: "shop", stage: "dev", entryPoint: "", files: {} };
function setup(replaceCreatesFirst = false) {
  const events: ReconcilerEvent[] = [];
  const emit = (event: ReconcilerEvent) => {
    events.push(event);
  };
  let attempts = 0;
  const settings = {
    waits: 0,
    failRead: false,
    failCreate: false,
    beforeCreate: async (_name: string) => {},
  };
  const Item = resource<{
    Key: { name: string };
    CreateParams: { name: string };
    UpdateParams: {};
    ReadResult: {};
  }>({
    deletes: false,
    type: "test/run/Item",
    provider: "test",
    replaceCreatesFirst,
  })
    .defineSchema({
      name: {
        propertyType: "param",
        primaryKey: true,
        immutable: true,
        presence: "required",
        value: string(),
      },
    } as const)
    .defineOperations({
      publicUrls: ({ params }) => ["https://" + params.name + ".example.org"],
      create: async ({ name }) => {
        await settings.beforeCreate(name);
        if (attempts++ < settings.waits) {
          throw new ResourceOperationPendingError("role acceptance", {
            retryAfterMs: 1,
            cause: new Error("role rejected"),
            advice: "Check trust",
          });
        }
        if (settings.failCreate) throw new Error("create failed");
      },
      read: async (key) => {
        if (settings.failRead) throw new Error("read failed");
        return key;
      },
      delete: async () => {},
    });
  const item = new Item("a", { config: { name: "one" } });
  const group = { type: "test/group", id: "shop" };
  item.group = { ...group, parents: [] };
  const deployment = {
    command: "deploy" as const,
    accounts: [],
    deployment: project,
    resources: [item],
  };
  const options = {
    deployment,
    emit,
    databasePath: ":memory:",
    executionId: "first",
  };
  return { options, events, settings, item, Item, group, emit };
}

it("reports every retry, one result per resource, saved URLs and destroy", async () => {
  const { options, events, settings, item, group } = setup();
  settings.waits = 2;
  const runtime = new NodeDurableRuntime({
    deployment: project,
    databasePath: ":memory:",
  });
  try {
    const result = await deployApp({
      ...options,
      databasePath: undefined,
      runtime,
    });
    expect(events[0]).toMatchObject({
      event: "reconciler.run.started",
      workflow: "deploy",
      total: 1,
    });
    expect(
      events.filter((e) => e.event === "reconciler.operation.waiting"),
    ).toMatchObject(
      [1, 2].map((attempt) => ({
        attempt,
        group,
        message: "role acceptance",
        cause: "role rejected",
        advice: "Check trust",
        operation: "create",
      })),
    );
    expect(
      events.filter((e) => e.event === "reconciler.resource.finished"),
    ).toMatchObject([
      { resourceId: item.id, group, outcome: "created", action: "create" },
    ]);
    expect(result).toMatchObject({
      status: "ok",
      created: 1,
      urls: { [item.id]: ["https://one.example.org"] },
    });
    expect(events.at(-1)).toMatchObject({
      ...result,
      event: "reconciler.run.finished",
    });
    for (const event of events) {
      expect(new Date(event.at!).toISOString()).toBe(event.at);
      if ("resourceId" in event) expect(event.group).toEqual(group);
    }
    expect(
      await deployApp({
        ...options,
        databasePath: undefined,
        runtime,
        executionId: "second",
      }),
    ).toMatchObject({ unchanged: 1, created: 0 });
    const destroyed = await destroyApp({
      ...options,
      databasePath: undefined,
      runtime,
      executionId: "third",
      deployment: { ...options.deployment, command: "destroy" },
    });
    expect(destroyed).toMatchObject({ status: "ok", deleted: 1, urls: {} });
    expect(events.at(-1)).toMatchObject({
      ...destroyed,
      event: "reconciler.run.finished",
    });
  } finally {
    runtime.close();
  }
});

it("keeps the rejection, the cause and the IDs that blocked another resource", async () => {
  const { options, events, settings, item, Item } = setup();
  settings.waits = 4;
  const dependent = new Item("b", { config: { name: "two" } });
  dependent.dependOn(item);
  options.deployment.resources.push(dependent);
  await expect(
    deployApp({ ...options, maxOperationAttempts: 2 }),
  ).rejects.toThrow();
  expect(events.at(-1)).toMatchObject({
    event: "reconciler.run.finished",
    status: "failed",
    failed: 1,
    "not-run": 1,
    resources: [
      {
        id: item.id,
        outcome: "failed",
        action: "create",
        exists: false,
        declaredAt: expect.stringContaining("run-result.test.ts"),
        error: { cause: "role rejected", advice: "Check trust" },
      },
      { id: dependent.id, outcome: "not-run", needs: [item.id] },
    ],
  });
});

it("reports that the resource exists when its first read fails", async () => {
  const { options, events, settings } = setup();
  settings.waits = 1;
  settings.failRead = true;
  await expect(deployApp(options)).rejects.toThrow("read failed");
  expect(events).toContainEqual(
    expect.objectContaining({
      event: "reconciler.operation.waiting",
      cause: "role rejected",
    }),
  );
  const failure = events.find(
    (event) => event.event === "reconciler.resource.finished",
  );
  if (failure?.event !== "reconciler.resource.finished") {
    throw new Error("Missing resource result");
  }
  expect(failure.error).toEqual({ message: "read failed" });
  expect(events.at(-1)).toMatchObject({
    event: "reconciler.run.finished",
    status: "failed",
    resources: [
      { action: "create", exists: true, error: { message: "read failed" } },
    ],
  });
});

it("finishes even if preparing the app failed", async () => {
  const { options, events } = setup();
  await expect(
    deployApp({
      ...options,
      deployment: { ...options.deployment, command: "destroy" },
    }),
  ).rejects.toThrow();
  expect(events.at(-1)).toMatchObject({
    event: "reconciler.run.finished",
    status: "failed",
    error: {
      message: expect.stringContaining(
        "Cannot deploy an app prepared for destroy",
      ),
    },
  });
});

it("finishes stateless runs on success and on failure", async () => {
  const { Item, emit, events } = setup();
  let fail = false;
  const Ephemeral = stateless(Item, {
    config: ["name"],
    async deploy(resource, context) {
      return context.change("create", async () => {
        if (fail) throw new Error("stateless failure");
        return await resource.getParams();
      });
    },
  });
  const run = () =>
    deployStatelessApp({
      emit,
      deployment: {
        ...project,
        state: false,
        declare: async () => {
          new Ephemeral("one", { config: { name: "one" } });
        },
      },
    });
  const result = await run();
  expect(result.created).toBe(1);
  expect(Object.values(result.urls)).toEqual([["https://one.example.org"]]);
  expect(events.at(-1)).toMatchObject({
    ...result,
    event: "reconciler.run.finished",
  });
  fail = true;
  await expect(run()).rejects.toThrow("stateless failure");
  expect(events.at(-1)).toMatchObject({
    event: "reconciler.run.finished",
    status: "failed",
    failed: 1,
  });
});

it("delivers a failure while a different create is still pending", async () => {
  const { options, events, settings, item, Item } = setup();
  const pending = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  settings.beforeCreate = async (name) => {
    if (name === "two") {
      started.resolve();
      await pending.promise;
    } else {
      await started.promise;
      throw new Error("rejected");
    }
  };
  options.deployment.resources.push(new Item("b", { config: { name: "two" } }));
  const run = expect(deployApp(options)).rejects.toThrow("rejected");
  try {
    await expect
      .poll(
        () =>
          events.find(
            (event) => event.event === "reconciler.resource.finished",
          ),
        { timeout: 3000 },
      )
      .toMatchObject({ resourceId: item.id, outcome: "failed" });
    expect(events.at(-1)?.event).not.toBe("reconciler.run.finished");
  } finally {
    pending.resolve();
    await run;
  }
  expect(events.at(-1)).toMatchObject({
    event: "reconciler.run.finished",
    failed: 1,
    created: 1,
  });
  expect(
    events.filter((event) => event.event === "reconciler.resource.finished"),
  ).toHaveLength(2);
});

it("counts only the saved resources in destroy, including when there are none", async () => {
  const { options, events, Item, item } = setup();
  const runtime = new NodeDurableRuntime({
    deployment: project,
    databasePath: ":memory:",
  });
  const extra = new Item("b", { config: { name: "two" } });
  const destroy = (executionId: string) =>
    destroyApp({
      runtime,
      executionId,
      emit: options.emit,
      deployment: {
        ...options.deployment,
        command: "destroy",
        resources: [item, extra],
      },
    });
  try {
    expect(await destroy("empty")).toMatchObject({
      resources: [],
      unchanged: 0,
      deleted: 0,
    });
    expect(events).toMatchObject([
      { event: "reconciler.run.started", total: 0 },
      { event: "reconciler.run.finished" },
    ]);
    await deployApp({ ...options, databasePath: undefined, runtime });
    events.length = 0;
    expect(await destroy("partial")).toMatchObject({
      resources: [{ id: item.id, outcome: "deleted" }],
      unchanged: 0,
      deleted: 1,
    });
    expect(events[0]).toMatchObject({
      event: "reconciler.run.started",
      total: 1,
    });
  } finally {
    runtime.close();
  }
});

it.each([true, false])(
  "reports whether a failed replacement kept the old copy (create first %s)",
  async (createFirst) => {
    const { options, events, settings, Item } = setup(createFirst);
    const runtime = new NodeDurableRuntime({
      deployment: project,
      databasePath: ":memory:",
    });
    try {
      const run = { ...options, databasePath: undefined, runtime };
      await deployApp(run);
      settings.failCreate = true;
      options.deployment.resources = [
        new Item("a", { config: { name: "two" } }),
      ];
      await expect(
        deployApp({ ...run, executionId: "second" }),
      ).rejects.toThrow("create failed");
      expect(events.at(-1)).toMatchObject({
        resources: [
          {
            action: "replace",
            outcome: "failed",
            oldCopy: createFirst ? "kept" : "deleted",
          },
        ],
      });
    } finally {
      runtime.close();
    }
  },
);

it("clears the wait after a successful stateless create before reporting a read failure", async () => {
  const { Item, emit, events } = setup();
  let attempts = 0;
  const Endpoint = stateless(Item, {
    config: ["name"],
    async deploy(_resource, context) {
      await context.change("create", async () => {
        if (attempts++ === 0) {
          throw new ResourceOperationPendingError("role acceptance", {
            retryAfterMs: 1,
            cause: new Error("role rejected"),
            advice: "Check trust",
          });
        }
      });
      throw new Error("confirmation failed");
    },
  });
  await expect(
    deployStatelessApp({
      emit,
      deployment: {
        ...project,
        state: false,
        declare: async () => {
          new Endpoint("a", { config: { name: "one" } });
        },
      },
    }),
  ).rejects.toThrow("confirmation failed");
  expect(events).toContainEqual(
    expect.objectContaining({
      event: "reconciler.operation.waiting",
      cause: "role rejected",
    }),
  );
  const result = events.at(-1);
  if (result?.event !== "reconciler.run.finished") {
    throw new Error("Missing run result");
  }
  expect(result.resources[0]?.exists).toBe(true);
  expect(result.resources[0]?.error).toEqual({
    message: "confirmation failed",
  });
});
