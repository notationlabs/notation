import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { containsSensitiveMarker } from "../../../packages/reconciler/test/helpers/resources";
import { ResourceCreationUnknownError } from "../../../packages/resource/src/resource-operation";
import type { ReconcilerEvent } from "../../../packages/reconciler/src/events";
import type { PlanNode } from "../../../packages/reconciler/src/plan";
import {
  resourceStateStore,
  type ResourceRecord,
} from "../../../packages/reconciler/src/durable/stores";
import type { createRuntime } from "../../../packages/reconciler/test/helpers/in-memory-runtime";
import type { defineWorld } from "../../../packages/reconciler/test/helpers/fake-cloud";
import { manifest, type Item, types, typeOf } from "./cases";

function kinds(world: Deployment["world"]) {
  return Object.fromEntries(
    Object.entries(types).map(([name, type]) => [
      typeOf(name),
      {
        sensitive: { secrets: [], password: [] },
        schemaFields: Object.keys(world.registry.get(typeOf(name))!.schema),
        primary: "name",
        createFirst: type.assigned === "opaque",
        fixed: ["path", "keys", "outputKeys"],
        stable: type.assigned ? ["name", "serial"] : ["serial"],
        finds: type.assigned === "searchable",
        changing: ["revision"],
        required: ["serial", "revision"],
        updatable: [
          "rid",
          "value",
          "password",
          "links",
          "outputLinks",
          "secrets",
        ],
        names: type.createFirst ? [{ param: "name", max: 64 }] : [],
        blocks: type.blocks.map(typeOf),
      },
    ]),
  );
}

type Message =
  | { op: "done"; nodes: PlanNode[]; error: string }
  | { op: "register" | "records" }
  | { op: "write" | "remove"; id: string; record: ResourceRecord }
  | {
      op: "find" | "read" | "create" | "update" | "delete";
      instance: {
        id: string;
        type: string;
        params: Record<string, unknown>;
        outputs: Record<string, unknown>;
      };
      changed: string[];
    };

type Deployment = {
  world: ReturnType<typeof defineWorld>;
  runtime: ReturnType<typeof createRuntime>;
};

async function answer(
  { runtime, world }: Deployment,
  message: Exclude<Message, { op: "done" }>,
) {
  const { stores, state } = runtime;
  switch (message.op) {
    case "register":
      return { kinds: kinds(world) };
    case "records":
      return state.values();
    case "write":
      await stores
        .store(resourceStateStore, state.storeId(message.id))
        .update(() => message.record);
      return {};
    case "remove":
      await stores.deleteStore({
        definition: resourceStateStore,
        id: state.storeId(message.id),
      });
      return {};
  }
  const { id, type, params, outputs } = message.instance;
  const Class = world.registry.get(type as `test/apply-graph/${string}`)!;
  // A lookup, read or delete can lack a value that is no longer in the code.
  // A create or update with its hash has to fail.
  const known = Object.entries(params).filter(
    ([, value]) => !containsSensitiveMarker(value),
  );
  const writes = message.op === "create" || message.op === "update";
  const provider = new Class(id, {
    config: writes ? params : Object.fromEntries(known),
  });
  const key = { name: params.name ?? outputs.name };
  try {
    switch (message.op) {
      case "find":
        return { output: await provider.find!(params) };
      case "read":
        return { output: await provider.read!(key) };
      case "create":
        return { output: (await provider.create(params)) ?? {} };
      case "update": {
        const patch = Object.fromEntries(
          message.changed.map((field) => [field, params[field]]),
        );
        await provider.update!(key, patch, params, outputs);
        break;
      }
      case "delete":
        await provider.delete(key, outputs);
        break;
    }
    return { output: {} };
  } catch (error) {
    return {
      fault:
        error instanceof Error && error.name === "ResourceNotFoundError"
          ? "not-found"
          : message.op === "delete" || ResourceCreationUnknownError.is(error)
            ? "unknown"
            : "refused",
      message: String(error),
    };
  }
}

function start(program: string) {
  const child = spawn(program, [], { stdio: ["pipe", "pipe", "inherit"] });
  const lines = createInterface({ input: child.stdout })[
    Symbol.asyncIterator
  ]();
  return { child, lines };
}

export class Blood {
  private session?: ReturnType<typeof start>;
  constructor(private program: string) {}
  stop() {
    this.session?.child.kill("SIGKILL");
    this.session = undefined;
  }
  async run(
    deployment: Deployment,
    app: Item[],
    plan: boolean,
    replace?: string,
    hash?: string,
    concurrency = 1,
    overlapReads = false,
  ): Promise<PlanNode[]> {
    const session = (this.session ??= start(this.program));
    const send = (obj: unknown) =>
      session.child.stdin.write(JSON.stringify(obj) + "\n");
    const pending = new Map<string, Promise<unknown>>();
    send({ manifest: manifest(app), plan, replace, hash, concurrency });
    for (;;) {
      const line = await session.lines.next();
      if (!this.session) throw new Error("simulated process crash");
      if (line.done) {
        this.session = undefined;
        throw new Error("Blood exited");
      }
      const message: Message | ReconcilerEvent | { op: "resume"; id: string } =
        JSON.parse(line.value);
      if ("event" in message) {
        deployment.runtime.events.push(message);
        send({});
        continue;
      }
      if (message.op === "resume") {
        const task = pending.get(message.id);
        if (!task) throw new Error("Unexpected resume " + message.id);
        const ticket = { confirm: message.id };
        const reply = await Promise.race([task, ticket]);
        if (!this.session) throw new Error("simulated process crash");
        if (reply !== ticket) pending.delete(message.id);
        send(reply);
        continue;
      }
      if (
        concurrency > 1 &&
        (message.op === "create" ||
          message.op === "update" ||
          (overlapReads && message.op === "read"))
      ) {
        const id = message.instance.id;
        if (pending.has(id)) throw new Error("Overlapping calls to " + id);
        pending.set(id, answer(deployment, message));
        send({ confirm: id });
        continue;
      }
      if (message.op === "done") {
        if (pending.size) throw new Error("Blood left calls in flight");
        if (message.error) throw new Error(message.error);
        return message.nodes;
      }
      if (plan && (message.op === "write" || message.op === "remove")) {
        throw new Error("Plan changed the record of " + message.id);
      }
      const reply = await answer(deployment, message);
      if (!this.session) throw new Error("simulated process crash");
      send(reply);
    }
  }
}
