import { mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, it } from "vitest";
import {
  api,
  describeE2e,
  queuesWithPrefix,
  runPrefix,
  useProject,
} from "../e2e";

type StoredSubscription = {
  id: string;
  name: string;
  enabled: boolean;
  events: string[];
  source: { type: string; workflow_name?: string; worker_name?: string };
  destination: { type: string; queue_id: string };
};

const SUBSCRIPTIONS = "/event_subscriptions/subscriptions";
const WORKFLOW = "cloudflare:queues-event-subscription:events:workflow";
const BUILDS = "cloudflare:queues-event-subscription:events:builds";

// The tests never start an instance, because Cloudflare bills for them.
describeE2e("QueuesEventSubscription", () => {
  const project = useProject();
  const { scope } = project;
  const workflowName = `${scope}orders`;
  // Cloudflare stores the spaces, the letters and the order of the events.
  const name = `${scope}Bestellungen für Müller  `;

  const workflowEvents = {
    SubscriptionName: name,
    Events: ["instance.started", "instance.completed"],
  };

  /** Declares a subscription to the workflow and to the Worker's builds. */
  function writeProject({
    workflow = workflowEvents,
    queue = "events",
    builds = true,
    orders = "workflow",
  }: {
    workflow?: object;
    queue?: "events" | "other";
    builds?: boolean;
    /** The end of the ID of the workflow's subscription. */
    orders?: string | false;
  } = {}) {
    project.write(
      "infra/main.ts",
      `
      import { bundle } from "@notation/build/resources";
      import { queues, workers, workflows } from "@notation/cloudflare/resources";

      const code = bundle({ id: "api", platform: "workerd", entry: "worker/api.ts" });
      const script = new workers.WorkerScript("worker:api", {
        config: { CompatibilityDate: "2026-10-12" },
        dependencies: { code },
      });
      const orders = new workflows.Workflow("workflow:orders", {
        config: { WorkflowName: "${workflowName}", ClassName: "Orders" },
        dependencies: { script },
      });
      const events = new queues.Queue("queue:events", { config: { QueueName: "${scope}events" } });
      const other = new queues.Queue("queue:other", { config: { QueueName: "${scope}other" } });
      ${
        orders
          ? `new queues.QueuesEventSubscription("events:${orders}", {
        config: {
          ...${JSON.stringify(workflow)},
          QueueId: ${queue}.outputRef("QueueId"),
          Source: { Type: "workflows.workflow", WorkflowName: orders.outputRef("WorkflowName") },
        },
      });`
          : ""
      }
      ${
        builds
          ? `new queues.QueuesEventSubscription("events:builds", {
        config: {
          SubscriptionName: "${scope}builds",
          QueueId: events.outputRef("QueueId"),
          Source: { Type: "workersBuilds.worker", WorkerName: script.outputRef("ScriptName") },
          Events: ["build.failed"],
          Enabled: false,
        },
      });`
          : ""
      }
      `,
    );
  }

  async function call<T>(...request: Parameters<typeof api>): Promise<T> {
    const { errors, result } = await api<T>(...request);
    expect(errors).toEqual([]);
    return result;
  }

  async function queueId(queue: "events" | "other"): Promise<string> {
    const found = (await queuesWithPrefix(scope)).find(
      ({ queue_name }) => queue_name === `${scope}${queue}`,
    );
    return found!.queue_id;
  }

  /** The subscriptions of the queue, by the type of their source. */
  async function subscriptionsOf(queue: string) {
    const found = await call<StoredSubscription[]>(
      "GET",
      `${SUBSCRIPTIONS}?queue_id=${queue}&per_page=100`,
    );
    return {
      workflow: found.find(({ source }) => source.workflow_name),
      builds: found.find(({ source }) => source.worker_name),
    };
  }

  const decisions = async () =>
    Object.fromEntries(
      (await project.plan()).nodes
        .filter(({ id }) => id.includes("queues-event-subscription"))
        .map(({ id, decision }) => [id, decision]),
    );

  const unchanged = { [WORKFLOW]: "noop", [BUILDS]: "noop" };

  beforeAll(() => {
    project.onCleanup(async () => {
      const found = await call<StoredSubscription[]>(
        "GET",
        `${SUBSCRIPTIONS}?per_page=100&order=created_at&direction=desc`,
      );
      const left = found.filter((stored) => stored.name.startsWith(runPrefix));
      if (left.length > 0) {
        throw new Error(
          `The run left these event subscriptions: ${left.map(({ id }) => id).join(", ")}`,
        );
      }
    });
    const link = path.join(project.root, "node_modules/@notation/build");
    mkdirSync(path.dirname(link), { recursive: true });
    symlinkSync(
      fileURLToPath(
        new URL("../../node_modules/@notation/build", import.meta.url),
      ),
      link,
      "dir",
    );
    project.write(
      "worker/api.ts",
      `
      import { WorkflowEntrypoint } from "cloudflare:workers";

      export class Orders extends WorkflowEntrypoint {
        async run(_event, step) {
          return step.do("reply", async () => "ok");
        }
      }

      export default { fetch: () => new Response("ok") };
      `,
    );
    writeProject();
  });

  let created: StoredSubscription;

  it("creates the subscriptions with a new queue, workflow and Worker", async () => {
    await project.notation("deploy");

    const [events, workers] = [
      await queueId("events"),
      await project.workerNames(),
    ];
    const { workflow, builds } = await subscriptionsOf(events);
    created = workflow!;
    expect(workflow).toMatchObject({
      name,
      enabled: true,
      events: ["instance.started", "instance.completed"],
      source: { type: "workflows.workflow", workflow_name: workflowName },
    });
    expect(builds).toMatchObject({
      name: `${scope}builds`,
      enabled: false,
      events: ["build.failed"],
      source: { type: "workersBuilds.worker", worker_name: workers[0] },
    });
  });

  it("changes nothing on the next deploy", async () => {
    expect(await decisions()).toEqual(unchanged);
    await project.notation("deploy");

    expect((await subscriptionsOf(await queueId("events"))).workflow).toEqual(
      created,
    );
  });

  it("changes the name, the events, the state and the queue in place", async () => {
    writeProject({
      queue: "other",
      workflow: {
        SubscriptionName: `${scope}renamed`,
        Events: ["instance.completed"],
        Enabled: false,
      },
    });
    await project.notation("deploy");

    expect((await subscriptionsOf(await queueId("events"))).workflow).toBe(
      undefined,
    );
    expect(
      (await subscriptionsOf(await queueId("other"))).workflow,
    ).toMatchObject({
      id: created.id,
      name: `${scope}renamed`,
      enabled: false,
      events: ["instance.completed"],
    });
    expect(await decisions()).toEqual(unchanged);
  });

  it("explains events that Cloudflare refuses, and keeps the subscription", async () => {
    writeProject({ workflow: { ...workflowEvents, Events: ["build.failed"] } });
    await expect(project.notation("deploy")).rejects.toThrow(
      /Check that the source has each of the Events \(build\.failed\)/,
    );
    expect(
      (await subscriptionsOf(await queueId("other"))).workflow,
    ).toMatchObject({ id: created.id, events: ["instance.completed"] });
  });

  it("sets back what changes outside notation, and creates a deleted subscription again", async () => {
    writeProject();
    await project.notation("deploy");
    const events = await queueId("events");
    const { builds } = await subscriptionsOf(events);
    await call("PATCH", `${SUBSCRIPTIONS}/${created.id}`, {
      enabled: false,
      events: ["instance.completed", "instance.started"],
    });
    await call("DELETE", `${SUBSCRIPTIONS}/${builds!.id}`);
    expect(await decisions()).toEqual({
      [WORKFLOW]: "drift-update",
      [BUILDS]: "drift-recreate",
    });

    await project.notation("deploy");

    const restored = await subscriptionsOf(events);
    expect(restored.workflow).toMatchObject({
      id: created.id,
      enabled: true,
      events: created.events,
    });
    expect(restored.builds).toMatchObject({ events: ["build.failed"] });
    expect(await decisions()).toEqual(unchanged);
  });

  it("deletes the subscription before it replaces the workflow, and creates it again", async () => {
    const id = "cloudflare:workflow:orders";
    const override = ["--override-loss-protection", id];
    const { nodes } = await project.plan(["--replace", id, ...override]);
    const { instanceHash } = nodes.find((node) => node.id === id)!;
    await project.notation([
      "deploy",
      "--replace",
      `${id}@${instanceHash}`,
      ...override,
    ]);

    const { workflow } = await subscriptionsOf(await queueId("events"));
    expect(workflow!.id).not.toBe(created.id);
    expect(workflow).toMatchObject({ name, events: created.events });
    created = workflow!;
  });

  it("doesn't take over or delete a subscription that it didn't create", async () => {
    writeProject({ orders: false });
    await project.notation("deploy");
    const events = await queueId("events");
    expect((await subscriptionsOf(events)).workflow).toBeUndefined();
    const theirs = await call<StoredSubscription>("POST", SUBSCRIPTIONS, {
      name: `${scope}theirs`,
      events: ["instance.started"],
      source: { type: "workflows.workflow", workflow_name: workflowName },
      destination: { type: "queues.queue", queue_id: events },
    });
    project.onCleanup(async () => {
      await api("DELETE", `${SUBSCRIPTIONS}/${theirs.id}`);
    });

    writeProject();
    await expect(project.notation("deploy")).rejects.toThrow(
      `already has an event subscription for the source workflows.workflow ${workflowName}`,
    );

    writeProject({ orders: false, builds: false });
    await project.notation("deploy");
    expect(await subscriptionsOf(events)).toEqual({
      workflow: theirs,
      builds: undefined,
    });
    await call("DELETE", `${SUBSCRIPTIONS}/${theirs.id}`);
  });

  it("deletes the subscriptions with everything else on destroy", async () => {
    writeProject();
    await project.notation("deploy");
    const events = await queueId("events");
    expect((await subscriptionsOf(events)).workflow).toBeDefined();

    await project.notation("destroy");

    expect(await subscriptionsOf(events)).toEqual({
      workflow: undefined,
      builds: undefined,
    });
  });
});
