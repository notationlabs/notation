import { setConfigFile, type Deployment } from "@notation/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { deployApp } = vi.hoisted(() => ({ deployApp: vi.fn() }));

vi.mock("@notation/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@notation/core")>()),
  deployApp,
  reviewApp: async () => ({
    createdAt: "",
    nodes: [],
    approval: { code: "", digest: "" },
  }),
  prepareApp: async (deployment: Deployment) => ({
    deployment,
    command: "deploy",
    resources: [],
    accounts: [],
  }),
}));
const deployStateStore = vi.hoisted(() => vi.fn());
vi.mock("../src/state", () => ({ deployStateStore }));
vi.mock("../src/compile", () => ({ compile: vi.fn(async () => undefined) }));

const { deploy } = await import("../src/deploy");
const { CliError } = await import("../src/cli-error");
const { runWithErrorHandling } = await import("../src/run-with-error-handling");

const failed = {
  event: "reconciler.resource.finished",
  resourceId: "aws:sqs-queue:orders",
  resourceType: "aws/sqs/Queue",
  durationMs: 400,
  action: "create",
  outcome: "failed",
  error: { message: "Access denied" },
};

/** Runs a deploy that sends `events` and then fails. */
async function deployFailing(
  events: object[],
  state?: Deployment["state"],
  error: Error = new Error("The run failed"),
) {
  deployApp.mockImplementation(async ({ emit }) => {
    for (const event of events) emit(event);
    emit({
      event: "reconciler.run.finished",
      status: "failed",
      durationMs: 400,
    });
    throw error;
  });
  const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const exitCode = await runWithErrorHandling(
    () =>
      deploy(
        {
          app: "orders",
          stage: "dev",
          entryPoint: "infra.ts",
          files: {},
          state,
        },
        { logger },
      ),
    { logger, command: "deploy" },
  );
  const stdout = write.mock.calls.map(([text]) => text).join("");
  return {
    exitCode,
    stdout,
    stderr: logger.error.mock.calls.flat().join("\n"),
  };
}

beforeEach(() => setConfigFile("/app/notation.config.ts"));
afterEach(() => {
  setConfigFile(undefined);
  vi.restoreAllMocks();
});

it("prints a failure that a row shows only once", async () => {
  const { exitCode, stdout, stderr } = await deployFailing([failed]);

  expect(exitCode).toBe(1);
  expect(stdout).toContain("Access denied");
  expect(stdout).toContain("✗ Failed to deploy orders:dev");
  expect(stderr).toBe("");
});

it("prints the error of a run that fails before it changes a resource", async () => {
  const { exitCode, stdout, stderr } = await deployFailing([]);

  expect(exitCode).toBe(1);
  expect(stdout).not.toContain("Failed to deploy");
  expect(stderr).toContain("✗ Error: The run failed");
});

it("says that nothing was changed if the run stopped before its first change", async () => {
  const started = { event: "reconciler.run.started", total: 1 };
  const change = {
    event: "reconciler.operation.lifecycle",
    resourceId: failed.resourceId,
    resourceType: failed.resourceType,
    operation: "create",
    status: "start",
  };
  const stopped = await deployFailing([started]);
  expect(stopped.exitCode).toBe(2);
  expect(stopped.stderr).toContain("Nothing was changed");
  expect((await deployFailing([started, change])).exitCode).toBe(1);
});

it.each([true, false])(
  "says that the deploy created the state store before it stopped: %s",
  async (changed) => {
    const store = { name: "orders-state", declare: vi.fn() };
    deployStateStore.mockResolvedValue({
      changed,
      runtime: { close: vi.fn() },
    });
    const started = { event: "reconciler.run.started", total: 1 };
    for (const error of [
      new Error("The run failed"),
      new CliError("Stopped", { details: ["Nothing was changed"] }),
    ]) {
      const { exitCode, stderr } = await deployFailing(
        [started],
        store as never,
        error,
      );
      expect(exitCode).toBe(changed ? 1 : 2);
      expect(stderr.includes("Nothing was changed")).toBe(!changed);
      expect(stderr.includes("created the state store orders-state")).toBe(
        changed,
      );
    }
  },
);
