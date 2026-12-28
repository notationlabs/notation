import type { Plan } from "@notation/core";
import { describe, expect, it } from "vitest";
import {
  hasChanges,
  planCounts,
  planRows,
  type ViewNode,
} from "../../src/render/plan-view";

const plain = (_format: unknown, text: string) => text;

const node = (
  id: string,
  decision: ViewNode["decision"],
  more: Partial<ViewNode> = {},
): ViewNode => ({
  id,
  type: "aws/sqs/Queue",
  decision,
  params: {},
  dependsOn: [],
  ...more,
});

const plan = (...nodes: ViewNode[]): Plan => ({ createdAt: "", nodes });
const rows = (...nodes: ViewNode[]) =>
  planRows(plan(...nodes), { style: plain }).join("\n");

describe("planRows", () => {
  it("shows changed fields, and puts lost data last", () => {
    expect(
      rows(
        node("aws:sqs-queue:refunds", "delete-orphan", { deletes: "messages" }),
        node("aws:sqs-queue:orders", "update", {
          changes: [
            {
              field: "VisibilityTimeout",
              before: 30,
              after: 60,
              beforeFrom: "state",
            },
          ],
        }),
        node("aws:sqs-queue:invoices", "create"),
      ),
    ).toBe(`~ aws:sqs-queue:orders
  ························
  - VisibilityTimeout: 30
  + VisibilityTimeout: 60
  ························
+ aws:sqs-queue:invoices

With data loss:

- aws:sqs-queue:refunds  and its messages`);
  });

  it("says what a replace deletes", () => {
    expect(
      rows(
        node("aws:sqs-queue:invoices", "replace", {
          deletes: "messages",
          replaceOrder: "create-first",
          replaceFields: [{ name: "FifoQueue", known: true }],
          changes: [
            {
              field: "FifoQueue",
              before: false,
              after: true,
              beforeFrom: "state",
            },
          ],
        }),
      ),
    ).toBe(`With data loss:

± aws:sqs-queue:invoices
  ······························································
  - FifoQueue: false
  + FifoQueue: true  # forces replacement
  ······························································
  Creates a new queue, then deletes the old one and its messages
  ······························································`);
  });

  it("says which value of a drifted field is where", () => {
    expect(
      rows(
        node("aws:sqs-queue:orders", "drift-update", {
          changes: [
            {
              field: "VisibilityTimeout",
              before: 5,
              after: 60,
              beforeFrom: "cloud",
            },
          ],
        }),
        node("aws:sqs-queue:invoices", "drift-recreate"),
      ),
    ).toBe(`~ aws:sqs-queue:orders
  ········································
  Drift: changed outside Notation
  ········································
  - VisibilityTimeout: 5  # in AWS
  + VisibilityTimeout: 60  # in your code
  ········································
+ aws:sqs-queue:invoices  deleted outside Notation`);
  });

  it("never prints a hidden value", () => {
    expect(
      rows(
        node("aws:lambda:worker", "update", {
          changes: [
            {
              field: "Environment.API_KEY",
              before: { $hidden: true },
              after: { $hidden: true },
              beforeFrom: "state",
            },
            { field: "Timeout", after: 30, beforeFrom: "state" },
            { field: "Description", before: null, beforeFrom: "state" },
            {
              field: "Role",
              before: "a",
              after: { $unknown: "after-apply" },
              beforeFrom: "state",
            },
          ],
        }),
      ),
    ).toBe(`~ aws:lambda:worker
  ···································
  Environment.API_KEY: secret changed
  ···································
  + Timeout: 30
  - Description: null
  - Role: "a"
  + Role: (known after deploy)
  ···································`);
  });

  it("prints only the changed lines of a policy", () => {
    const policy = (action: string) =>
      JSON.stringify({
        Version: "2012-10-17",
        Statement: [{ Effect: "Allow", Action: action, Resource: "*" }],
      });
    expect(
      rows(
        node("aws:lambda:worker:role", "update", {
          changes: [
            {
              field: "PolicyDocument",
              before: policy("sqs:SendMessage"),
              after: policy("sqs:*"),
              beforeFrom: "state",
            },
          ],
        }),
      ),
    ).toBe(`~ aws:lambda:worker:role
  ···············································
  - PolicyDocument: "Action": "sqs:SendMessage",
  + PolicyDocument: "Action": "sqs:*",
  ···············································`);
  });

  it("keeps the rows of a group together", () => {
    const worker = { type: "aws/lambda", id: "worker" };
    expect(
      rows(
        node("a", "create", { group: worker }),
        node("b", "create"),
        node("c", "create", { group: worker }),
      ),
    ).toBe("+ a\n+ c\n+ b");
  });

  it("says that a replace is only possible", () => {
    expect(
      rows(
        node("bus", "replace", {
          type: "aws/event-bridge/EventBus",
          replaceOrder: "delete-first",
          replaceFields: [{ name: "Name", known: false }],
        }),
        node("rule", "replace", {
          replaceOrder: "delete-first",
          replacedDependency: "bus",
        }),
      ),
    )
      .toBe(`± bus  If it's replaced, deploy deletes the event bus, then creates a new one
± rule
  Deletes the queue, then creates a new one
  Only replaced if bus is replaced`);
  });

  it.each<
    [string, Partial<ViewNode> & { decision: ViewNode["decision"] }, string]
  >([
    [
      "the placeholder of a cycle",
      { decision: "create", placeholder: true, cycle: ["b"] },
      "+ a  created without its links to b, and then updated with them",
    ],
    [
      "a create that continues an earlier one",
      { decision: "create", mayTakeOver: true },
      "+ a  continues a create that didn't finish",
    ],
    [
      "the copy that an earlier replace left",
      { decision: "delete-retired", retiredAt: "2026-01-01" },
      "- a  left by a replace at 2026-01-01",
    ],
    [
      "a resource without a class",
      { decision: "keep-orphan" },
      "! a  left in place, because Notation can't load its class",
    ],
    [
      "a new value of a credential",
      { decision: "noop", rotates: ["token"] },
      "~ a  new value for token",
    ],
    [
      "a replace that the user asked for",
      {
        decision: "replace",
        replaceOrder: "delete-first",
        replaceFields: [{ requested: true, known: true }],
        brokenDependents: ["web"],
      },
      `± a
  Replaced because of --replace
  Deletes the queue, then creates a new one
  Not usable from web until deploy has updated them`,
    ],
  ])("prints %s", (_name, more, expected) => {
    expect(rows(node("a", more.decision, more))).toBe(expected);
  });

  it("tells a passed credential from one that gets a new value", () => {
    const nodes = plan(node("a", "noop", { rotates: ["token", "key"] }));
    const overrides = {
      replace: [],
      credential: [{ id: "a", name: "key", variable: "KEY" }],
    };
    expect(planRows(nodes, { style: plain, overrides })).toEqual([
      "~ a",
      "  new value for token",
      "  value from --credential for key",
    ]);
  });
});

it("counts the actions, without the ones that are zero", () => {
  const nodes = plan(
    node("a", "create"),
    node("b", "drift-recreate"),
    node("c", "noop"),
    node("d", "keep-orphan"),
  );
  expect(planCounts(nodes, plain)).toEqual([
    "  + 2 to create",
    "  ! 1 left in place",
    "  · 1 unchanged",
  ]);
  expect(hasChanges(nodes)).toBe(true);
  expect(hasChanges(plan(node("c", "noop")))).toBe(false);
});
