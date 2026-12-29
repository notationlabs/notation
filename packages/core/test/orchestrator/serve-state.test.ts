import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { serveState } from "src/orchestrator/serve-state";
import { NodeDurableRuntime } from "src/provisioner/durable-runtime";
import { describe, expect, it, onTestFinished } from "vitest";

type Reply = { error?: string; records?: { id: string }[] };

/** One machine's state client. All of them use the clock of the store. */
function connect(databasePath: string, clock: () => number) {
  const runtime = new NodeDurableRuntime({
    deployment: { app: "shop", stage: "prod" },
    databasePath,
  });
  const input = new PassThrough();
  const waiting: ((reply: Reply) => void)[] = [];
  let greeted = false;
  const done = serveState(
    {
      deploymentId: runtime.deploymentId,
      storeClient: runtime.storeClient,
      state: runtime.state,
      clock,
      checkRemoteStore: async () => {},
    } as unknown as NodeDurableRuntime,
    {
      input,
      write: (line) => {
        if (greeted) waiting.shift()!(JSON.parse(line));
        greeted = true;
      },
    },
  );
  return {
    ask: (request: object) =>
      new Promise<Reply>((resolve) => {
        waiting.push(resolve);
        input.write(`${JSON.stringify(request)}\n`);
      }),
    async close() {
      input.end();
      await done;
      runtime.close();
    },
  };
}

const bus = (id: string, name: string) => ({
  id,
  type: "aws/eventBridge/EventBus",
  provider: "@notation/aws/resources",
  group: null,
  config: {},
  params: { Name: name },
  output: { Name: name },
  dependsOn: [],
  lastOperation: "create",
  lastOperationAt: "2026-01-01T00:00:00.000Z",
});

describe("serveState", () => {
  async function twoMachines(clock = Date.now) {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-state-"));
    const database = path.join(directory, "workflows.db");
    const first = connect(database, clock);
    const second = connect(database, clock);
    onTestFinished(async () => {
      await first.close();
      await second.close();
      await rm(directory, { recursive: true });
    });
    return { first, second };
  }

  it("reviews the same store identity under the lease before upgrading", async () => {
    const { first, second } = await twoMachines();
    const record = bus("aws:eventbridge-bus:orders", "orders");
    await first.ask({ op: "lock" });
    expect(await first.ask({ op: "write", record })).toMatchObject({
      error: expect.any(String),
    });
    expect(await first.ask({ op: "upgrade" })).toEqual({ count: 0 });
    expect(await first.ask({ op: "write", record })).toEqual({});
    await first.ask({ op: "unlock" });
    const snapshot = await second.ask({ op: "records" });
    expect(snapshot).toMatchObject({
      records: [
        {
          ...record,
          version: expect.any(Number),
          instanceId: expect.any(String),
        },
      ],
    });
    await second.ask({ op: "lock" });
    expect(await second.ask({ op: "records" })).toEqual(snapshot);
  });

  it("refuses a second lock while the first one is held", async () => {
    const { first, second } = await twoMachines();
    expect(await first.ask({ op: "lock" })).toEqual({});
    expect(await second.ask({ op: "lock" })).toEqual({
      error: "Another deploy of shop:prod is running",
    });
    expect(await first.ask({ op: "renew" })).toEqual({});
  });

  it("can take the lock again after an unlock", async () => {
    // The CLI does this if it has to load a provider package first.
    const { first, second } = await twoMachines();
    for (const machine of [first, first, second]) {
      expect(await machine.ask({ op: "lock" })).toEqual({});
      expect(await machine.ask({ op: "unlock" })).toEqual({});
    }
  });

  it("stops a deploy that slept past its lease, once another one took it", async () => {
    let slept = 0;
    const { first, second } = await twoMachines(() => Date.now() + slept);
    expect(await first.ask({ op: "lock" })).toEqual({});
    slept = 61_000;
    expect(await second.ask({ op: "lock" })).toEqual({});
    const renewed = await first.ask({ op: "renew" });
    const written = await first.ask({ op: "write", record: bus("a", "a") });
    expect({ renewed, written }).toEqual({
      renewed: { error: expect.any(String) },
      written: { error: expect.any(String) },
    });
  });
});
