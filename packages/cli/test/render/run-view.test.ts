import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunEvent } from "../../src/render/run-events";
import { createRunView } from "../../src/render/run-view";
import { liveScreen, plainScreen } from "../../src/render/screen";
import { Terminal } from "./terminal";

const plain = (_format: unknown, text: string) => text;

const start = (resourceId: string, operation = "create") =>
  ({
    level: "info",
    event: "reconciler.operation.lifecycle",
    operation,
    status: "start",
    resourceId,
    resourceType: "test/run/Thing",
  }) as unknown as RunEvent;
const finished = (
  resourceId: string,
  outcome: string,
  more: object = {},
): RunEvent =>
  ({
    event: "reconciler.resource.finished",
    resourceId,
    resourceType: "test/run/Thing",
    durationMs: 400,
    action: "create",
    outcome,
    ...more,
  }) as unknown as RunEvent;
const waiting = (resourceId: string): RunEvent =>
  ({
    event: "reconciler.operation.waiting",
    resourceId,
    operation: "create",
    attempt: 1,
    message: "Waiting for Lambda to accept the role",
    cause: "The role can't be assumed by Lambda.",
    advice: "Check that lambda.amazonaws.com can assume the role.",
  }) as RunEvent;
const total = (count: number): RunEvent => ({
  level: "info",
  event: "reconciler.run.started",
  workflow: "deploy",
  total: count,
});
const done = (status: "ok" | "failed", more: object = {}) =>
  ({
    event: "reconciler.run.finished",
    status,
    durationMs: 1600,
    ...more,
  }) as RunEvent;

const options = {
  style: plain,
  workflow: "deploy" as const,
  deploymentId: "orders:dev",
  again: "notation deploy --stage dev",
};

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("in CI", () => {
  function run() {
    let text = "";
    const output = { write: (chunk: string) => ((text += chunk), true) };
    const view = createRunView({
      ...options,
      screen: plainScreen(output as never),
    });
    return { view, text: () => text };
  }

  it("prints each finished change once, and the result", () => {
    const { view, text } = run();
    view.emit(total(3));
    view.emit(start("aws:sqs-queue:orders"));
    view.emit(finished("aws:sqs-queue:orders", "created"));
    view.emit(
      finished("aws:lambda:worker", "unchanged", { action: undefined }),
    );
    view.emit(finished("aws:api:public", "unchanged", { action: undefined }));
    view.emit(done("ok", { urls: { "aws:api:public": "https://a.example" } }));
    view.finish();
    expect(text()).toBe(`+ aws:sqs-queue:orders  0.4s

✓ Deployed orders:dev in 1.6s
  + 1 resource created
  · 2 resources unchanged

aws:api:public: https://a.example
`);
  });

  it("says that nothing changed", () => {
    const { view, text } = run();
    view.emit(finished("a", "unchanged", { action: undefined }));
    view.emit(done("ok"));
    view.finish();
    expect(text()).toBe(`✓ No changes to orders:dev, checked in 1.6s
  · 1 resource unchanged
`);
  });

  it("explains a wait after 15 seconds, and isn't quiet for long", () => {
    const { view, text } = run();
    view.emit(start("aws:lambda:worker"));
    view.emit(waiting("aws:lambda:worker"));
    vi.advanceTimersByTime(14_000);
    expect(text()).toBe("");
    vi.advanceTimersByTime(1_000);
    expect(text()).toBe(`! aws:lambda:worker  creating, 15s
  Waiting for: Lambda to accept the role
  AWS: The role can't be assumed by Lambda.
  Check: lambda.amazonaws.com can assume the role
`);
    vi.advanceTimersByTime(20_000);
    expect(text()).toContain("Still waiting for aws:lambda:worker, 35s\n");
    view.close();
  });

  it("repeats a failure, and lists what wasn't run", () => {
    const { view, text } = run();
    view.emit(start("aws:lambda:worker"));
    view.emit(
      finished("aws:lambda:worker", "failed", {
        durationMs: 200,
        declaredAt: "infra/main.ts:9",
        error: {
          message: "Not authorized",
          call: {
            provider: "AWS",
            call: "CreateFunction",
            service: "lambda",
            command: "CreateFunctionCommand",
            status: 403,
            code: "AccessDenied",
          },
        },
      }),
    );
    view.emit(finished("aws:sqs-queue:orders", "created"));
    view.emit(
      finished("aws:sqs-mapping:orders", "not-run", {
        needs: ["aws:lambda:worker"],
      }),
    );
    view.emit(done("failed"));
    view.finish();
    const failure = `✗ aws:lambda:worker  create failed, 0.2s
  AWS: Not authorized
  Request: CreateFunctionCommand, status 403, AccessDenied
  Source: infra/main.ts:9
`;
    expect(text()).toBe(`${failure}+ aws:sqs-queue:orders  0.4s

${failure}
– aws:sqs-mapping:orders
  not run because it needs aws:lambda:worker

✗ Failed to deploy orders:dev after 1.6s
  ✗ 1 resource failed
  – 1 resource not run
  + 1 resource created

Fix the error, then run:
  notation deploy --stage dev
`);
  });

  it("says what a stopped run did", () => {
    const { view, text } = run();
    view.emit(start("a", "update"));
    view.stop();
    expect(text()).toBe(`! a  update started, and may still finish

Stopped the deploy of orders:dev

To continue, run:
  notation deploy --stage dev
`);
    const nothing = run();
    nothing.view.stop();
    expect(nothing.text()).toContain("  Nothing was changed\n");
  });
});

describe("in a terminal", () => {
  function run(size = { columns: 80, rows: 24 }) {
    const terminal = new Terminal(size);
    const screen = liveScreen(terminal.output);
    return { view: createRunView({ ...options, screen }), terminal, screen };
  }

  it("keeps rows in place, and the status line last", () => {
    const { view, terminal } = run();
    view.emit(total(9));
    view.emit(start("role"));
    view.emit(start("worker"));
    vi.advanceTimersByTime(250);
    expect(terminal.lines()).toEqual([expect.stringMatching(/2 of 9 checked/)]);
    vi.advanceTimersByTime(250);
    expect(terminal.lines()).toEqual([
      "○ role  creating, 0s",
      "○ worker  creating, 0s",
      "",
      expect.stringMatching(/^. 2 of 9 checked  0s$/),
    ]);
    view.emit(finished("role", "created"));
    view.emit(waiting("worker"));
    expect(terminal.lines()).toEqual([
      "+ role  0.4s",
      "○ worker  creating, 0s, waiting for Lambda to accept the role",
      "",
      expect.stringMatching(/^. 2 of 9 checked, 1 changed  0s$/),
    ]);
    view.emit(finished("worker", "created"));
    view.emit(done("ok"));
    view.finish();
    expect(terminal.lines()).toEqual([
      "+ role  0.4s",
      "+ worker  0.4s",
      "",
      "✓ Deployed orders:dev in 1.6s",
      "  + 2 resources created",
    ]);
  });

  it("prints other output above the rows", () => {
    const { view, terminal } = run();
    view.emit(start("role"));
    vi.advanceTimersByTime(500);
    process.stderr.write("a warning\n");
    expect(terminal.lines()).toEqual([
      "a warning",
      "○ role  creating, 0s",
      "",
      expect.stringMatching(/1 checked/),
    ]);
    view.close();
  });

  it("lets finished rows scroll away when the list is too long", () => {
    const { view, terminal } = run({ columns: 80, rows: 8 });
    view.emit(start("slow"));
    vi.advanceTimersByTime(500);
    for (let i = 0; i < 10; i++) view.emit(finished(`r${i}`, "created"));
    expect(terminal.lines()).toContain("+ r0  0.4s");
    view.emit(finished("slow", "created"));
    view.emit(done("ok"));
    view.finish();
    const lines = terminal.lines();
    for (let i = 0; i < 10; i++) {
      expect(lines.filter((line) => line === `+ r${i}  0.4s`)).toHaveLength(1);
    }
    expect(lines.filter((line) => line.includes("slow"))).toEqual([
      "+ slow  0.4s",
    ]);
  });

  it("says which updates the provider doesn't return yet", () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const view = createRunView({ ...options, screen: plainScreen() });
    view.emit(
      finished("aws:sqs-queue:orders", "unchanged", {
        ignoredDrift: ["VisibilityTimeout"],
      }),
    );
    view.emit(done("ok"));
    view.finish();
    const text = write.mock.calls.map(([chunk]) => chunk).join("");
    write.mockRestore();
    expect(text).toContain(
      "aws:sqs-queue:orders: VisibilityTimeout was updated just now, and AWS still returns the old value",
    );
  });

  it("shows the last answer from the provider once a wait gives up", () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const view = createRunView({ ...options, screen: plainScreen() });
    view.emit(
      finished("aws:lambda:worker", "failed", {
        error: {
          message:
            "Gave up waiting for Lambda to accept the role after 30 attempts",
          cause: "The role can't be assumed by Lambda.",
          advice: "Check that lambda.amazonaws.com can assume the role.",
          call: { provider: "AWS", command: "CreateFunctionCommand" },
        },
      }),
    );
    const text = write.mock.calls.map(([chunk]) => chunk).join("");
    write.mockRestore();
    view.close();
    expect(text).toBe(`✗ aws:lambda:worker  create failed, 0.4s
  Gave up waiting for Lambda to accept the role after 30 attempts
  AWS: The role can't be assumed by Lambda.
  Request: CreateFunctionCommand
  Check: lambda.amazonaws.com can assume the role
`);
  });
});
