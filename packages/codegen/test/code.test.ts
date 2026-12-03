import { describe, expect, it } from "vitest";
import type { BlueprintError } from "../src/blueprint.ts";
import { messageMatcher } from "../src/code.ts";

const error = (fields: Partial<BlueprintError>) =>
  ({ kind: "invalid input", ...fields }) as BlueprintError;

describe("messageMatcher", () => {
  it("leaves out the message of an error with a code of its own", () => {
    const own = error({ code: "A", message: "text" });

    expect(messageMatcher(own, [own, error({ code: "B" })])).toBeUndefined();
  });

  it("matches the message of an error that shares its code", () => {
    const first = error({ code: "A", message: "first" });
    const second = error({ code: "A", message: "second" });

    expect(messageMatcher(first, [first, second])).toBe("first");
  });

  it("matches a message with placeholders as a regex", () => {
    const own = error({ message: "Log group '{name}' not found." });

    expect(messageMatcher(own, [own])).toEqual({
      matches: "^Log group '.*' not found\\.$",
    });
  });

  it("leaves out the message of the only error of its code without one", () => {
    const bare = error({ code: "A" });
    const other = error({ code: "A", message: "other" });

    expect(messageMatcher(bare, [bare, other])).toBeUndefined();
  });

  it("refuses two errors of one code without a message", () => {
    const first = error({ code: "A" });
    const second = error({ code: "A", kind: "retry" });

    expect(() => messageMatcher(first, [first, second])).toThrow(
      "has neither a code of its own nor a message to match",
    );
  });

  it("matches the message of an error without a code", () => {
    const own = error({ status: 400, message: "Bad request" });

    expect(messageMatcher(own, [own])).toBe("Bad request");
  });

  it("matches an error without a code or message by a status of its own", () => {
    const own = error({ status: 429, kind: "retry" });

    expect(messageMatcher(own, [own, error({ status: 400 })])).toBeUndefined();
  });

  it("refuses an error without a code or message whose status another error has", () => {
    const first = error({ status: 400 });
    const second = error({ status: 400, kind: "refused" });

    expect(() => messageMatcher(first, [first, second])).toThrow(
      "has no code or message, and no status of its own",
    );
  });
});
