import type { Deployment, Plan } from "@notation/core";
import { expect, it, vi } from "vitest";
import { ExitCode, exitCodeOf } from "../src/cli-error";

const deployment: Deployment = {
  app: "orders-app",
  stage: "prod",
  entryPoint: "/project/infra/app.ts",
  files: {},
};

const { planApp } = vi.hoisted(() => ({
  planApp: vi.fn(async (): Promise<Plan> => ({ createdAt: "", nodes: [] })),
}));

vi.mock("@notation/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@notation/core")>()),
  planApp,
  prepareApp: async (deployment: Deployment) => ({
    deployment,
    command: "plan",
    resources: [],
    accounts: [],
  }),
}));
vi.mock("../src/compile", () => ({ compile: vi.fn(async () => undefined) }));

const { plan } = await import("../src/plan");

async function planJson() {
  const chunks: string[] = [];
  const write = vi
    .spyOn(process.stdout, "write")
    .mockImplementation((chunk) => chunks.push(String(chunk)) > 0);
  const error = await plan(deployment, {
    output: "json",
    logger: { info: () => {}, warn: () => {}, error: () => {} },
  }).then(
    () => undefined,
    (error: unknown) => error,
  );
  write.mockRestore();
  const events = chunks.join("").trimEnd().split("\n");
  return { error, events: events.map((line) => JSON.parse(line)) };
}

it("prints a JSON event for each resource, and the result last", async () => {
  const node = {
    id: "role",
    type: "test/plan/role",
    decision: "replace" as const,
    replaceOrder: "create-first" as const,
    params: {},
    dependsOn: [],
  };
  planApp.mockResolvedValueOnce({ createdAt: "now", nodes: [node] });

  expect((await planJson()).events).toEqual([
    { version: 1, event: "plan.resource", ...node },
    {
      version: 1,
      event: "plan.finished",
      status: "ok",
      createdAt: "now",
      counts: { replace: 1 },
    },
  ]);
});

it("prints a JSON result for a plan that fails", async () => {
  const failure = new Error("Can't read the state");
  planApp.mockRejectedValueOnce(failure);

  const { error, events } = await planJson();

  expect(error).toBe(failure);
  expect(exitCodeOf(error)).toBe(ExitCode.Unchanged);
  expect(events).toEqual([
    {
      version: 1,
      event: "plan.finished",
      status: "failed",
      error: { name: "Error", message: "Can't read the state" },
    },
  ]);
});

it("fails for a credential that deploy cannot get, with deploy commands for the same config, stage and request", async () => {
  const core =
    await vi.importActual<typeof import("@notation/core")>("@notation/core");
  planApp.mockRejectedValueOnce(
    new core.UnobtainableCredentialError(
      [
        {
          consumer: "app-key-secret",
          producer: "app",
          producerType: "github/App",
          name: "privateKey",
          reason: "consumer-added",
          rotateManually:
            "Generate a new private key in the GitHub App's settings, under Private keys.",
          instanceHash: "5d2e8b17",
        },
      ],
      { replace: [{ id: "queue", instanceHash: "0c4d9e21" }] },
    ),
  );
  const logger = { ...console, info: () => undefined };

  const error = await plan(deployment, {
    logger,
    config: "jobs.config.ts",
    overrides: { replace: [{ id: "queue" }] },
  }).catch((e: Error) => e);

  expect((error as Error).message).toBe(
    [
      "`app-key-secret` is new, and takes `app.privateKey`. Notation does not store the value, and `github/App` has no operation that issues another.",
      "",
      "  Generate a new private key in the GitHub App's settings, under Private keys. Then set the environment variable `APP_PRIVATE_KEY` to the value, and pass it:",
      "    notation deploy --config jobs.config.ts --stage prod --replace queue@0c4d9e21 --credential app.privateKey@5d2e8b17=APP_PRIVATE_KEY",
      "",
      "  Or replace `app`. Deploy deletes `app` and creates it again with a new value, so whatever exists only in the old `app` is lost:",
      "    notation deploy --config jobs.config.ts --stage prod --replace queue@0c4d9e21 --replace app@5d2e8b17",
    ].join("\n"),
  );
});

it("prints the deploy command of a --credential with the instance hash", async () => {
  planApp.mockResolvedValueOnce({
    createdAt: "",
    nodes: [
      {
        id: "app",
        type: "github/App",
        decision: "noop",
        rotates: ["privateKey"],
        instanceHash: "7b1e52c0",
        params: {},
        dependsOn: [],
      },
    ],
  });
  const lines: string[] = [];
  const logger = { ...console, info: (line: string) => lines.push(line) };

  await plan(deployment, {
    logger,
    overrides: {
      replace: [],
      credential: [{ id: "app", name: "privateKey", variable: "APP_KEY" }],
    },
  });

  expect(lines.at(-1)).toBe(
    "  notation deploy --stage prod --credential app.privateKey@7b1e52c0=APP_KEY",
  );
});

it("prints a requested replace, and the deploy command with the instance hash", async () => {
  planApp.mockResolvedValueOnce({
    createdAt: "",
    nodes: [
      {
        id: "lambda:orders:role",
        type: "aws/lambda/LambdaIamRole",
        decision: "replace",
        replaceFields: [{ requested: true, known: true }],
        replaceOrder: "create-first",
        instanceHash: "3c1f9a02",
        params: {},
        dependsOn: [],
      },
      {
        id: "lambda:orders",
        type: "aws/lambda/LambdaFunction",
        decision: "update",
        instanceHash: "9e04b7d1",
        params: {},
        dependsOn: ["lambda:orders:role"],
      },
    ],
  });
  const lines: string[] = [];
  const logger = { ...console, info: (line: string) => lines.push(line) };
  const overrides = {
    replace: [{ id: "lambda:orders:role" }],
    overrideLossProtection: ["lambda:orders:role"],
  };

  await plan(deployment, {
    logger,
    overrides,
    config: "jobs.config.ts",
  });

  expect(planApp).toHaveBeenLastCalledWith(
    expect.objectContaining({ overrides }),
  );
  expect(lines.slice(2, 4)).toEqual([
    "± lambda:orders:role",
    "  Replaced because of --replace",
  ]);
  expect(lines.at(-1)).toBe(
    "  notation deploy --config jobs.config.ts --stage prod --replace lambda:orders:role@3c1f9a02 --override-loss-protection lambda:orders:role",
  );
});

it("quotes a value in the deploy command that the shell would split or expand", async () => {
  planApp.mockResolvedValueOnce({
    createdAt: "",
    nodes: [
      {
        id: "queue:it's",
        type: "test/plan/queue",
        decision: "replace",
        replaceFields: [{ requested: true, known: true }],
        instanceHash: "3c1f9a02",
        params: {},
        dependsOn: [],
      },
    ],
  });
  const lines: string[] = [];
  const logger = { ...console, info: (line: string) => lines.push(line) };

  await plan(
    { ...deployment, stage: "pr-12" },
    {
      logger,
      overrides: { replace: [{ id: "queue:it's" }] },
      config: "my app/notation.config.ts",
    },
  );

  expect(lines.at(-1)).toBe(
    "  notation deploy --config 'my app/notation.config.ts' --stage pr-12 --replace 'queue:it'\\''s@3c1f9a02'",
  );
});

it("prints no deploy command without a request", async () => {
  const lines: string[] = [];
  const logger = { ...console, info: (line: string) => lines.push(line) };

  await plan(deployment, { logger });

  expect(lines.join("\n")).not.toContain("To deploy this plan");
});
