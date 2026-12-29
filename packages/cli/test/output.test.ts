import { afterEach, describe, expect, it, vi } from "vitest";
import { createJsonOutput, resolveOutputMode } from "../src/output";

describe("resolveOutputMode", () => {
  it("is JSON only with --json", () => {
    expect(resolveOutputMode({})).toBe("text");
    expect(resolveOutputMode({ pretty: true })).toBe("text");
    expect(resolveOutputMode({ json: true })).toBe("json");
    expect(resolveOutputMode({ json: true, pretty: true })).toBe(
      "json-indented",
    );
  });
});

describe("createJsonOutput", () => {
  afterEach(() => vi.restoreAllMocks());

  function capture(mode: "json" | "json-indented") {
    let text = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
      text += chunk;
      return true;
    });
    const output = createJsonOutput(mode);
    output.print({ event: "plan.finished", status: "ok" });
    output.restore();
    return text;
  }

  it("prints an event on each line", () => {
    expect(capture("json")).toBe(
      '{"version":1,"event":"plan.finished","status":"ok"}\n',
    );
  });

  it("indents the events", () => {
    expect(capture("json-indented")).toBe(
      '{\n  "version": 1,\n  "event": "plan.finished",\n  "status": "ok"\n}\n',
    );
  });
});
