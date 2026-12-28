import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { serveState } from "src/orchestrator/serve-state";
import { NodeDurableRuntime } from "src/provisioner/durable-runtime";
import { describe, expect, it, onTestFinished } from "vitest";

type Reply = { error?: string; records?: { id: string }[] };

/** One machine's state client. Its clock is `skew` ahead of the others. */
function connect(databasePath: string, skew = 0) {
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
      clock: () => Date.now() + skew,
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
  async function twoMachines(skew: number) {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-state-"));
    const database = path.join(directory, "workflows.db");
    const first = connect(database);
    const second = connect(database, skew);
    onTestFinished(async () => {
      await first.close();
      await second.close();
      await rm(directory, { recursive: true });
    });
    return { first, second };
  }

  it("refuses a second lock while the first one is held", async () => {
    const { first, second } = await twoMachines(0);
    expect(await first.ask({ op: "lock" })).toEqual({});
    expect(await second.ask({ op: "lock" })).toEqual({
      error: "Another deploy of shop:prod is running",
    });
    expect(await first.ask({ op: "renew" })).toEqual({});
  });

  it("can take the lock again after an unlock", async () => {
    // The CLI does this if it has to load a provider package first.
    const { first, second } = await twoMachines(0);
    for (const machine of [first, first, second]) {
      expect(await machine.ask({ op: "lock" })).toEqual({});
      expect(await machine.ask({ op: "unlock" })).toEqual({});
    }
  });

  // A known bug. The first machine only looks at its own clock until its lease
  // runs out, so both machines change the deployment. See `assertHeld`.
  it.fails("stops a deploy whose lock another machine took", async () => {
    // The clock of the second machine is more than a lease ahead.
    const { first, second } = await twoMachines(61_000);
    expect(await first.ask({ op: "lock" })).toEqual({});
    const taken = await second.ask({ op: "lock" });
    // Either the second machine has to wait, or the first one has to stop.
    if (taken.error) return;
    const renewed = await first.ask({ op: "renew" });
    const written = await first.ask({ op: "write", record: bus("a", "a") });
    expect({ renewed, written }).toEqual({
      renewed: { error: expect.any(String) },
      written: { error: expect.any(String) },
    });
  });
});
