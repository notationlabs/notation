import { expect, it } from "vitest";
import { statusLines } from "../src/status";

const plain = (_format: unknown, text: string) => text;
const saved = (id: string, more: object = {}) =>
  ({
    version: 1,
    id,
    type: "aws/sqs/Queue",
    provider: "@notation/aws/resources",
    config: {},
    params: {},
    output: {},
    lastOperation: "create",
    lastOperationAt: "2026-12-28T12:00:00.000Z",
    ...more,
  }) as Parameters<typeof statusLines>[2][number];

it("lists what is deployed, what didn't finish, and the URLs", () => {
  expect(
    statusLines(plain, "orders:dev", [
      saved("aws:sqs-queue:refunds", { lastOperation: "creating" }),
      saved("aws:api:public", { urls: ["https://a.example"] }),
    ]).join("\n"),
  ).toBe(`orders:dev
From the saved state

· aws:api:public
! aws:sqs-queue:refunds
  create didn't finish, and the next deploy continues it

2 resources

aws:api:public: https://a.example`);
});

it("says that nothing is deployed", () => {
  expect(statusLines(plain, "orders:dev", [])).toEqual([
    "orders:dev",
    "From the saved state",
    "",
    "Nothing is deployed",
  ]);
});
