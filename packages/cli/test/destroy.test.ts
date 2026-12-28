import type { Deployment } from "@notation/core";
import { beforeEach, expect, it, vi } from "vitest";
import { ExitCode } from "../src/cli-error";

const deployment: Deployment = {
  app: "orders",
  stage: "dev",
  entryPoint: "/project/infra/app.ts",
  files: {},
};
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const { destroyApp, confirm, isInteractive } = vi.hoisted(() => ({
  destroyApp: vi.fn(async () => undefined),
  confirm: vi.fn(async (_question: string) => false),
  isInteractive: vi.fn(() => true),
}));
vi.mock("@notation/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@notation/core")>()),
  destroyApp,
  prepareApp: async (deployment: Deployment) => ({
    deployment,
    command: "destroy",
    resources: [],
    accounts: [],
  }),
}));
vi.mock("../src/compile", () => ({ compile: async () => undefined }));
vi.mock("../src/confirm", () => ({ confirm }));
vi.mock("../src/environment", () => ({ isInteractive }));

const { destroy } = await import("../src/destroy");

beforeEach(() => {
  vi.clearAllMocks();
  isInteractive.mockReturnValue(true);
});

it("destroys once the user says yes", async () => {
  confirm.mockResolvedValueOnce(true);
  await destroy(deployment, { logger });
  expect(confirm).toHaveBeenCalledWith(
    "Destroy orders:dev and delete its data?",
  );
  expect(destroyApp).toHaveBeenCalledOnce();
});

it("changes nothing when the user says no", async () => {
  await expect(destroy(deployment, { logger })).rejects.toMatchObject({
    exitCode: ExitCode.NeedsApproval,
    details: ["Nothing was changed"],
  });
  expect(destroyApp).not.toHaveBeenCalled();
});

it("prints the command with --yes when it can't ask", async () => {
  isInteractive.mockReturnValue(false);
  await expect(
    destroy(deployment, { logger, config: "infra/config.ts" }),
  ).rejects.toMatchObject({
    exitCode: ExitCode.NeedsApproval,
    fix: {
      command: "notation destroy --config infra/config.ts --stage dev --yes",
    },
  });
  expect(confirm).not.toHaveBeenCalled();
  expect(destroyApp).not.toHaveBeenCalled();
});

it("doesn't ask with --yes", async () => {
  isInteractive.mockReturnValue(false);
  await destroy(deployment, { logger, yes: true });
  expect(destroyApp).toHaveBeenCalledOnce();
});
