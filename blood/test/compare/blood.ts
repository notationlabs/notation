import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { PlanNode } from "../../../packages/reconciler/src/plan";
import {
  resourceStateStore,
  type ResourceRecord,
} from "../../../packages/reconciler/src/durable/stores";
import type { createRuntime } from "../../../packages/reconciler/test/helpers/in-memory-runtime";
import type { defineWorld } from "../../../packages/reconciler/test/helpers/fake-cloud";
import { manifest, type Item, types, typeOf } from "./cases";

const kinds = Object.fromEntries(
  Object.entries(types).map(([name, type]) => [
    typeOf(name),
    {
      primary: "name",
      fixed: ["path", "keys", "outputKeys"],
      stable: ["serial"],
      changing: ["revision"],
      required: ["serial", "revision"],
      updatable: ["rid", "value", "links", "outputLinks", "secrets"],
      names: type.createFirst ? [{ param: "name", max: 64 }] : [],
      blocks: type.blocks.map(typeOf),
    },
  ]),
);

type Message =
  | { op: "done"; nodes: PlanNode[]; error: string }
  | { op: "register" | "records" }
  | { op: "write" | "remove"; id: string; record: ResourceRecord }
  | {
      op: "read" | "create" | "update" | "delete";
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
      return { kinds };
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
  const provider = new Class(id, { config: params });
  const key = { name: params.name };
  try {
    switch (message.op) {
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
  ): Promise<PlanNode[]> {
    const session = (this.session ??= start(this.program));
    const send = (obj: unknown) =>
      session.child.stdin.write(JSON.stringify(obj) + "\n");
    send({ manifest: manifest(app), plan, replace, hash });
    for (;;) {
      const line = await session.lines.next();
      if (line.done) {
        this.session = undefined;
        throw new Error("Blood exited");
      }
      const message: Message = JSON.parse(line.value);
      if (message.op === "done") {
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
