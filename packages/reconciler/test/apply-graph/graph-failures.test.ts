import { describe, expect, it } from "vitest";
import { ResourcesFailedError, throwIfFailed } from "../../src/durable/graph";
import { markReported } from "../../src/reported-error";
import {
  UnobtainableCredentialError,
  type UnobtainableCredential,
} from "../../src/unobtainable-credential";

const notHeld = (consumer: string): UnobtainableCredential => ({
  consumer,
  producer: "app",
  producerType: "github/App",
  name: "privateKey",
  reason: "not-held",
});

const thrown = (fn: () => void) => {
  try {
    fn();
  } catch (error) {
    return error;
  }
  throw new Error("Nothing was thrown");
};

describe("throwIfFailed", () => {
  it("keeps the name of each error and the operation that reported it", () => {
    const reported = new Error("create refused");
    markReported(reported, { operation: "create", resourceId: "a" });
    const other = new TypeError("bad params");

    const error = thrown(() =>
      throwIfFailed(
        new Map([
          ["a", { status: "failed", error: reported }],
          ["b", { status: "failed", error: other }],
        ]),
        "deploy",
        "reason",
      ),
    );

    expect(ResourcesFailedError.is(error)).toBe(true);
    expect((error as ResourcesFailedError).failed).toEqual([
      {
        resourceId: "a",
        name: "Error",
        message: "create refused",
        stack: reported.stack,
        reportedOperation: { operation: "create", resourceId: "a" },
      },
      {
        resourceId: "b",
        name: "TypeError",
        message: "bad params",
        stack: other.stack,
      },
    ]);
  });

  it("keeps the stack of each error, with the stacks of its causes", () => {
    const cause = new Error("too short");
    const failure = new Error("invalid params", { cause });

    const error = thrown(() =>
      throwIfFailed(
        new Map([
          ["a", { status: "failed", error: failure }],
          ["b", { status: "blocked", after: ["a"] }],
        ]),
        "deploy",
        "reason",
      ),
    ) as ResourcesFailedError;

    expect(error.failed[0]!.stack).toBe(
      `${failure.stack}\nCaused by: ${cause.stack}`,
    );
  });

  it("lists the credentials of every UnobtainableCredentialError once, with their overrides", () => {
    const overrides = { replace: [{ id: "queue", instanceHash: "0c4d9e21" }] };

    const error = thrown(() =>
      throwIfFailed(
        new Map([
          [
            "a",
            {
              status: "failed",
              error: new UnobtainableCredentialError([notHeld("a")], overrides),
            },
          ],
          [
            "b",
            {
              status: "failed",
              error: new UnobtainableCredentialError([notHeld("b")], overrides),
            },
          ],
          ["c", { status: "blocked", after: ["a"] }],
        ]),
        "deploy",
        "reason",
      ),
    ) as ResourcesFailedError;

    expect(error.credentials).toEqual([notHeld("a")]);
    expect(error.overrides).toEqual(overrides);
  });

  it("indents the lines of a message after its first", () => {
    const error = thrown(() =>
      throwIfFailed(
        new Map([
          ["a", { status: "failed", error: new Error("one\ntwo") }],
          ["b", { status: "blocked", after: ["a"] }],
        ]),
        "destroy",
        "reason",
      ),
    ) as Error;

    expect(error.message).toBe(
      [
        "The destroy failed.",
        "These resources failed:",
        "  a: one",
        "    two",
        "These resources were left as they are, because reason:",
        "  b (after a)",
      ].join("\n"),
    );
  });
});
