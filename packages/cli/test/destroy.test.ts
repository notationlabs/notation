import type { Deployment } from "@notation/core";
import { beforeEach, expect, it, vi } from "vitest";

const deployment: Deployment = {
  app: "orders",
  stage: "dev",
  entryPoint: "/project/infra/app.ts",
  files: {},
};
const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

const { destroyApp, getApproval } = vi.hoisted(() => ({
  destroyApp: vi.fn(async () => undefined),
  getApproval: vi.fn(),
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
vi.mock("../src/approval", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/approval")>()),
  getApproval,
}));

const { destroy } = await import("../src/destroy");

beforeEach(() => vi.clearAllMocks());

it("passes the approval on, and keeps the user's flags in the command", async () => {
  const approval = { code: "3f9a1c07", digest: "digest" };
  getApproval.mockResolvedValue(approval);
  await destroy(deployment, {
    logger,
    config: "infra/config.ts",
    concurrency: 2,
  });
  expect(getApproval).toHaveBeenCalledWith(
    expect.objectContaining({
      workflow: "destroy",
      command:
        "notation destroy --config infra/config.ts --stage dev --concurrency 2",
    }),
  );
  expect(destroyApp).toHaveBeenCalledWith(
    expect.objectContaining({ approval }),
  );
});

it("keeps the TypeScript engine and config when Blood forwards destroy", async () => {
  getApproval.mockResolvedValue("all");
  await destroy(deployment, {
    logger,
    viaBlood: true,
    config: "/project/infra/config.ts",
  });
  expect(getApproval).toHaveBeenCalledWith(
    expect.objectContaining({
      command:
        "notation destroy --live --engine typescript --config /project/infra/config.ts --stage dev",
    }),
  );
});

it("deletes nothing without the approval", async () => {
  getApproval.mockRejectedValue(new Error("This destroy needs approval"));
  await expect(destroy(deployment, { logger })).rejects.toThrow(
    "needs approval",
  );
  expect(destroyApp).not.toHaveBeenCalled();
});
