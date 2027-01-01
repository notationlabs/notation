import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  ask,
  beforeChange,
  resource,
  ResourceCreationUnknownError,
  ResourceDeclinedError,
  type CreateAnswer,
} from "@notation/resource";
import { string } from "valibot";
import { afterEach, beforeEach, expect, it } from "vitest";
import { providerSession } from "src/orchestrator/serve-providers";
import {
  deployApp,
  NodeDurableRuntime,
  type ReconcilerEvent,
  type ResourceAnswerer,
} from "src/provisioner";

const project = { app: "shop", stage: "dev", entryPoint: "", files: {} };
const SECRET = "pasted-secret-value";

let directory: string;
let databasePath: string;
beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "create-asks-"));
  databasePath = path.join(directory, "workflows.db");
});
afterEach(() => fs.rmSync(directory, { recursive: true }));

/** Declares a token that only a person can create, and a worker that uses it. */
function setup() {
  const received: unknown[] = [];
  const atChange: unknown[] = [];
  const Token = resource<{
    Key: { TokenId: string };
    CreateParams: { Name: string };
    UpdateParams: {};
    ReadResult: {};
  }>({ type: "test/asks/Token", provider: "test", deletes: false })
    .defineSchema({
      Name: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        value: string(),
      },
      TokenId: {
        propertyType: "computed",
        presence: "required",
        primaryKey: true,
        value: string(),
      },
      Value: { propertyType: "credential", value: string() },
    } as const)
    .defineOperations({
      create: async function* ({ Name }) {
        for (let problem: string | undefined; ;) {
          const Value = yield* ask({
            page: "https://example.org/tokens",
            instructions: `Create the token ${Name}.`,
            problem,
          });
          if (Value.startsWith("pasted")) {
            await beforeChange();
            atChange.push(await records());
            return { TokenId: "token-1", Value };
          }
          problem = `The token ${Value} is not valid.`;
        }
      },
      rotateManually: { Value: "Roll the token." },
      delete: async () => {},
    });
  const Worker = resource<{
    Key: { Name: string };
    CreateParams: { Name: string; Token: string };
    UpdateParams: { Token: string };
    ReadResult: {};
  }>({ type: "test/asks/Worker", provider: "test", deletes: false })
    .defineSchema({
      Name: {
        propertyType: "param",
        presence: "required",
        primaryKey: true,
        immutable: true,
        value: string(),
      },
      Token: {
        propertyType: "param",
        presence: "required",
        sensitive: true,
        value: string(),
      },
    } as const)
    .defineOperations({
      create: async ({ Token }) => {
        received.push(Token);
      },
      update: async () => {},
      delete: async () => {},
    });
  const token = new Token("token", { config: { Name: "ci" } });
  const worker = new Worker("worker", {
    config: { Name: "worker", Token: token.credentials.Value },
  });
  const events: ReconcilerEvent[] = [];
  const deployment = {
    command: "deploy" as const,
    accounts: [],
    deployment: project,
    resources: [token, worker],
  };
  const deploy = (
    executionId: string,
    answer?: ResourceAnswerer,
    signal?: AbortSignal,
  ) =>
    deployApp({
      deployment,
      databasePath,
      executionId,
      answer,
      signal,
      emit: (event) => void events.push(event),
    });
  return { atChange, deploy, events, received, token };
}

async function records() {
  const runtime = new NodeDurableRuntime({ deployment: project, databasePath });
  try {
    return await runtime.state.values();
  } finally {
    runtime.close();
  }
}

function databaseText() {
  return fs
    .readdirSync(directory)
    .map((file) => fs.readFileSync(path.join(directory, file), "latin1"))
    .join("");
}

const answers =
  (asked: unknown[], ...values: string[]): ResourceAnswerer =>
  async (request) => {
    asked.push(request);
    return { kind: "answer", value: values.shift()! };
  };

it("asks again after a refused value, and saves no value", async () => {
  const { deploy, events, received, token } = setup();
  const asked: unknown[] = [];
  await deploy("first", answers(asked, "refused-value", SECRET));

  expect(asked).toMatchObject([
    { kind: "ask", resourceId: token.id, page: "https://example.org/tokens" },
    { problem: "The token <hidden> is not valid." },
  ]);
  expect(received).toEqual([SECRET]);
  expect(await records()).toMatchObject([
    { lastOperation: "create", output: { TokenId: "token-1" } },
    { lastOperation: "create" },
  ]);
  for (const text of [databaseText(), JSON.stringify(events)]) {
    expect(text).toContain("token-1".slice(0, 5));
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("refused-value");
  }

  await deploy("second", answers(asked));
  expect(asked).toHaveLength(2);
});

it.each<[string, ResourceAnswerer | undefined, string]>([
  ["nobody can answer", undefined, "nobody can be asked here"],
  [
    "the person declines",
    async () => ({ kind: "declined" }),
    "No value was given",
  ],
])("leaves no record when %s", async (_name, answer, reason) => {
  const { deploy, events } = setup();
  await expect(deploy("first", answer)).rejects.toThrow();
  const failed = JSON.stringify(events);
  expect(failed).toContain(reason);
  expect(failed).toContain("Create the token ci. https://example.org/tokens");
  expect(await records()).toEqual([]);

  events.length = 0;
  await deploy("second", answers([], SECRET));
  expect(events.map(({ event }) => event)).not.toContain(
    "reconciler.create.repeated",
  );
});

it("asks again after a deploy that stopped while it waited", async () => {
  const { deploy, events } = setup();
  const stop = new AbortController();
  let release!: (answer: CreateAnswer) => void;
  const stopped = deploy(
    "first",
    () => {
      setTimeout(() => stop.abort(new Error("stopped")));
      return new Promise((resolve) => (release = resolve));
    },
    stop.signal,
  );
  await expect(stopped).rejects.toThrow("stopped");
  // The create has not changed the provider yet, so no "creating" record is
  // left.
  expect(await records()).toEqual([]);

  const asked: unknown[] = [];
  await deploy("second", answers(asked, SECRET));
  expect(asked).toHaveLength(1);
  expect(events.map(({ event }) => event)).not.toContain(
    "reconciler.create.repeated",
  );
  release({ kind: "declined" });
});

it("keeps the instructions readable after a stray key", async () => {
  const { deploy, events } = setup();
  const replies: CreateAnswer[] = [
    { kind: "answer", value: "e" },
    { kind: "declined" },
  ];
  await expect(deploy("first", async () => replies.shift()!)).rejects.toThrow();
  expect(JSON.stringify(events)).toContain(
    "Create the token ci. https://example.org/tokens",
  );
});

it("has a creating record only while the create can change the provider", async () => {
  const { atChange, deploy, events } = setup();
  const seen: unknown[] = [];
  const values = ["refused-value", SECRET];
  await deploy("first", async () => {
    seen.push(await records());
    return { kind: "answer", value: values.shift()! };
  });
  expect(seen).toEqual([[], []]);
  expect(atChange).toMatchObject([[{ lastOperation: "creating" }]]);
  expect(await records()).toHaveLength(2);
  expect(events.map(({ event }) => event)).not.toContain(
    "reconciler.create.repeated",
  );
});

it("keeps the delivery and its lease while a person is slow", async () => {
  const { token } = setup();
  const runtime = new NodeDurableRuntime({
    deployment: project,
    databasePath,
    leaseDuration: 300,
  });
  let asked = 0;
  try {
    await deployApp({
      deployment: {
        command: "deploy",
        accounts: [],
        deployment: project,
        resources: [token],
      },
      runtime,
      executionId: "slow",
      emit: () => {},
      answer: async () => {
        asked++;
        await new Promise((resolve) => setTimeout(resolve, 1500));
        return { kind: "answer", value: SECRET };
      },
    });
  } finally {
    runtime.close();
  }
  expect(asked).toBe(1);
});

it("asks for Blood's terminal, then confirms the lock before a change", async () => {
  const { token } = setup();
  const asked: unknown[] = [];
  const answer = providerSession(
    [token as never],
    { app: "shop", stage: "dev" },
    "apply",
    undefined,
    answers(asked, SECRET),
  );
  const create = {
    op: "create" as const,
    instance: {
      id: token.id,
      type: token.type,
      config: {},
      params: { Name: "ci" },
      outputs: {},
    },
  };
  expect(await answer(create)).toEqual({ ask: "0" });
  expect(asked).toEqual([]);
  expect(await answer({ op: "resume", id: "0", terminal: true })).toEqual({
    answered: "0",
  });
  expect(await answer({ op: "resume", id: "0" })).toEqual({ confirm: "1" });
  const reply = await answer({ op: "resume", id: "1" });
  expect(reply).toMatchObject({ output: { TokenId: "token-1" } });
  expect(JSON.stringify(reply)).not.toContain(SECRET);

  expect(await answer(create)).toEqual({ ask: "2" });
  expect(await answer({ op: "resume", id: "2", terminal: false })).toEqual({
    answered: "2",
  });
  expect(await answer({ op: "resume", id: "2" })).toMatchObject({
    fault: "refused",
    message: expect.stringContaining("nobody can be asked here"),
  });
  expect(asked).toHaveLength(1);
});

it("can't ask once an earlier attempt may have made the resource", async () => {
  const { token } = setup();
  const asked: unknown[] = [];
  await expect(
    token.create({ Name: "ci" }, { started: true }, async (request) => {
      asked.push(request);
      return { kind: "answer", value: SECRET };
    }),
  ).rejects.toSatisfy(ResourceCreationUnknownError.is);
  expect(asked).toEqual([]);
});

it("runs the clean-up of a create whose caller fails", async () => {
  const { token } = setup();
  await expect(
    token.create({ Name: "ci" }, undefined, async () => {
      throw new Error("no terminal");
    }),
  ).rejects.toThrow("no terminal");
  await expect(token.create({ Name: "ci" })).rejects.toSatisfy(
    ResourceDeclinedError.is,
  );
});
