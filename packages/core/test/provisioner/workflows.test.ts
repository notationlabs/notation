import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { resource } from "@notation/resource";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NodeDurableRuntime } from "src/provisioner/durable-runtime";
import {
  assertResumable,
  deployApp,
  destroyApp,
  formatOverrides,
  planApp,
} from "src/provisioner";

const { getResourceGraph } = vi.hoisted(() => ({
  getResourceGraph: vi.fn(async (..._args: unknown[]) => {
    throw new Error("stop after evaluation");
  }),
}));

vi.mock("src/orchestrator/graph", () => ({ getResourceGraph }));

const deployment = {
  app: "orders-app",
  stage: "prod",
  entryPoint: "/project/infra/orders.ts",
  files: {},
};

beforeEach(() => {
  getResourceGraph.mockReset();
});

it.each([
  ["deployApp", () => deployApp({ deployment, executionId: "e" })],
  ["planApp", () => planApp({ deployment })],
  ["destroyApp", () => destroyApp({ deployment, executionId: "e" })],
])("%s evaluates infra with the deployment's app and stage", async (_, run) => {
  await expect(run()).rejects.toThrow("stop after evaluation");
  expect(getResourceGraph.mock.calls[0]?.slice(0, 2)).toEqual([
    deployment.entryPoint,
    { app: "orders-app", stage: "prod" },
  ]);
});

it("destroyApp evaluates infra without declaration checks", async () => {
  await expect(destroyApp({ deployment, executionId: "e" })).rejects.toThrow(
    "stop after evaluation",
  );
  expect(getResourceGraph.mock.calls[0]?.[2]).toEqual({
    declarationChecks: false,
  });
});

describe("assertResumable with overrides", () => {
  const saved = {
    replace: [
      { id: "role", instanceHash: "3c1f9a02" },
      { id: "bucket", instanceHash: "9e04b7d1" },
    ],
    overrideLossProtection: ["bucket"],
  };

  it("allows a resume that leaves out the flags, or passes the same ones in any order", () => {
    expect(() => assertResumable("e", { overrides: saved }, {})).not.toThrow();
    expect(() =>
      assertResumable(
        "e",
        { overrides: saved },
        {
          overrides: {
            replace: [...saved.replace].reverse(),
            overrideLossProtection: ["bucket"],
          },
        },
      ),
    ).not.toThrow();
  });

  it("accepts a resume that repeats a flag", () => {
    expect(() =>
      assertResumable(
        "e",
        { overrides: saved },
        {
          overrides: {
            replace: [...saved.replace, saved.replace[0]!],
            overrideLossProtection: ["bucket", "bucket"],
          },
        },
      ),
    ).not.toThrow();
  });

  it("refuses a resume with other flags", () => {
    expect(() =>
      assertResumable(
        "e",
        { overrides: saved },
        { overrides: { replace: [saved.replace[0]!] } },
      ),
    ).toThrow(
      "Execution e was started with --replace bucket@9e04b7d1 --replace role@3c1f9a02 --override-loss-protection bucket. Leave out --replace and --credential, or pass the same flags.",
    );
    expect(() =>
      assertResumable("e", {}, { overrides: { replace: [saved.replace[0]!] } }),
    ).toThrow(
      "Execution e was started without --replace or --credential. Leave out --replace, --override-loss-protection and --credential.",
    );
  });

  it("refuses a resume with another --credential", () => {
    const credential = { id: "app", name: "privateKey", variable: "KEY" };
    expect(() =>
      assertResumable(
        "e",
        {
          overrides: {
            replace: [],
            credential: [{ ...credential, instanceHash: "7b1e52c0" }],
          },
        },
        {
          overrides: {
            replace: [],
            credential: [{ ...credential, instanceHash: "3c90a1f4" }],
          },
        },
      ),
    ).toThrow(
      "Execution e was started with --credential app.privateKey@7b1e52c0=KEY.",
    );
  });

  it("formats no request as no flags", () => {
    expect(formatOverrides(undefined)).toBe("");
  });
});

describe("assertResumable with run options", () => {
  it("allows a resume that passes the saved options or leaves them out", () => {
    const saved = { driftDetection: false, maxOperationAttempts: 3 };
    expect(() =>
      assertResumable("e", saved, { driftDetection: false }),
    ).not.toThrow();
    expect(() => assertResumable("e", saved, {})).not.toThrow();
  });

  it("refuses a resume with another option value", () => {
    expect(() =>
      assertResumable("e", { driftDetection: false }, { driftDetection: true }),
    ).toThrow(
      "Execution e was started with driftDetection false, not true. Resume it with the same options.",
    );
    expect(() => assertResumable("e", {}, { maxOperationAttempts: 2 })).toThrow(
      "Execution e was started with maxOperationAttempts 30, not 2",
    );
  });

  it("checks a resume against the defaults when the execution saved no options", () => {
    expect(() =>
      assertResumable("e", {}, { driftDetection: true, dryRun: false }),
    ).not.toThrow();
    expect(() => assertResumable("e", {}, { driftDetection: false })).toThrow(
      "Execution e was started with driftDetection true, not false",
    );
  });
});

describe("deployApp run options", () => {
  const Thing = resource({ type: "test/workflows/thing", provider: "test" })
    .defineSchema({})
    .defineOperations({
      create: async () => undefined,
      delete: async () => undefined,
    });

  it("saves the default options, and checks a resume against them", async () => {
    const directory = await mkdtemp(path.join(tmpdir(), "notation-options-"));
    const databasePath = path.join(directory, "workflows.db");
    getResourceGraph.mockResolvedValue({
      resources: [new Thing("thing")],
    } as never);
    const deploy = (options: { driftDetection?: boolean; dryRun?: boolean }) =>
      deployApp({
        deployment,
        executionId: "e",
        databasePath,
        emit: () => {},
        ...options,
      });

    try {
      await deploy({});
      const runtime = new NodeDurableRuntime({ deployment, databasePath });
      const record = await runtime.execution("e");
      runtime.close();
      expect(record?.params).toEqual({
        dryRun: false,
        driftDetection: true,
        maxOperationAttempts: 30,
        deploymentId: "orders-app:prod",
      });

      await expect(deploy({ driftDetection: true })).resolves.toBeUndefined();
      await expect(deploy({ dryRun: false })).resolves.toBeUndefined();
      await expect(deploy({ driftDetection: false })).rejects.toThrow(
        "Execution e was started with driftDetection true, not false",
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
