import type { PreparedApp } from "@notation/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ExitCode } from "../src/cli-error";

const { reviewApp, confirm, isInteractive } = vi.hoisted(() => ({
  reviewApp: vi.fn(),
  confirm: vi.fn(async (_question: string) => false),
  isInteractive: vi.fn(() => true),
}));
vi.mock("@notation/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@notation/core")>()),
  reviewApp,
}));
vi.mock("../src/confirm", () => ({ confirm }));
vi.mock("../src/environment", () => ({ isInteractive }));

const { getApproval } = await import("../src/approval");

const approval = { code: "3f9a1c07", digest: "digest" };
const node = (id: string, decision: string, more: object = {}) => ({
  id,
  type: "aws/sqs/Queue",
  decision,
  dependsOn: [],
  ...more,
});
const lost = (id: string) => node(id, "delete-orphan", { deletes: "messages" });
const review = (...nodes: object[]) =>
  reviewApp.mockResolvedValue({ createdAt: "", nodes, approval });

const { write } = process.stdout;
let printed: string;
const ask = (
  workflow: "deploy" | "destroy",
  more: Partial<Parameters<typeof getApproval>[0]> = {},
) =>
  getApproval({
    app: {
      deployment: { app: "orders", stage: "dev" },
    } as PreparedApp,
    workflow,
    output: "text",
    command: `notation ${workflow} --stage dev`,
    ...more,
  });

beforeEach(() => {
  vi.stubEnv("FORCE_COLOR", "0");
  vi.clearAllMocks();
  isInteractive.mockReturnValue(true);
  printed = "";
  vi.spyOn(process.stdout, "write").mockImplementation((text) => {
    printed += text;
    return true;
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  // JSON output puts a function of its own in place of the spy.
  process.stdout.write = write;
});

it("doesn't ask about a deploy that loses no data", async () => {
  review(node("aws:sqs-queue:orders", "create"));
  expect(await ask("deploy")).toBeUndefined();
  expect(confirm).not.toHaveBeenCalled();
  expect(printed).toBe("");
});

it("names the data of a deploy that loses it, and lists it last", async () => {
  review(lost("aws:sqs-queue:refunds"), node("aws:sqs-queue:orders", "create"));
  confirm.mockResolvedValueOnce(true);
  expect(await ask("deploy")).toBe(approval);
  expect(confirm).toHaveBeenCalledWith(
    "Deploy orders:dev and delete the messages in aws:sqs-queue:refunds?",
  );
  expect(printed).toBe(`+ aws:sqs-queue:orders

With data loss:

- aws:sqs-queue:refunds  and its messages

`);
});

it("changes nothing after a no", async () => {
  review(lost("aws:sqs-queue:refunds"));
  await expect(ask("deploy")).rejects.toMatchObject({
    message: "Stopped",
    exitCode: ExitCode.NeedsApproval,
    details: ["Nothing was changed"],
  });
});

it("asks before every destroy that deletes something", async () => {
  confirm.mockResolvedValue(true);
  review(node("aws:lambda:worker", "delete-orphan", { deletes: false }));
  await ask("destroy");
  review(lost("a"), lost("b"));
  await ask("destroy");
  review();
  expect(await ask("destroy")).toBe(approval);
  expect(confirm.mock.calls).toEqual([
    ["Destroy orders:dev?"],
    ["Destroy orders:dev and delete the data in 2 resources?"],
  ]);
  confirm.mockResolvedValue(false);
});

it("prints a command with the code of the list when it can't ask", async () => {
  isInteractive.mockReturnValue(false);
  review(lost("aws:sqs-queue:refunds"));
  await expect(ask("deploy")).rejects.toMatchObject({
    message: "This deploy needs approval",
    exitCode: ExitCode.NeedsApproval,
    fix: {
      text: "To approve the data loss, run:",
      command: "notation deploy --stage dev --approve 3f9a1c07",
    },
  });
  expect(confirm).not.toHaveBeenCalled();
});

it("accepts only the code of the list as it is now", async () => {
  review(lost("aws:sqs-queue:refunds"));
  expect(await ask("deploy", { approve: "3f9a1c07" })).toBe(approval);
  await expect(ask("deploy", { approve: "00000000" })).rejects.toMatchObject({
    message: "The changes are not the ones that 00000000 approved",
    exitCode: ExitCode.NeedsApproval,
  });
  expect(confirm).not.toHaveBeenCalled();
});

it("prints what needs approval as an event with --json", async () => {
  review(lost("aws:sqs-queue:refunds"), node("aws:sqs-queue:orders", "create"));
  await expect(ask("deploy", { output: "json" })).rejects.toMatchObject({
    details: [
      "Nothing was changed",
      "Deletes aws:sqs-queue:refunds and its messages",
    ],
  });
  expect(JSON.parse(printed)).toEqual({
    version: 1,
    event: "approval.required",
    workflow: "deploy",
    deploymentId: "orders:dev",
    code: "3f9a1c07",
    command: "notation deploy --stage dev --approve 3f9a1c07",
    deletes: [
      {
        id: "aws:sqs-queue:refunds",
        type: "aws/sqs/Queue",
        decision: "delete-orphan",
        data: "messages",
      },
    ],
  });
});

it("approves everything with --yes, without a review", async () => {
  expect(await ask("destroy", { yes: true })).toBe("all");
  expect(reviewApp).not.toHaveBeenCalled();
});
