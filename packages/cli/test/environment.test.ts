import { describe, expect, it } from "vitest";
import { isInteractive } from "../src/environment";

const tty = { isTTY: true };

describe("isInteractive", () => {
  it("needs a terminal for both stdin and stdout", () => {
    expect(isInteractive({ stdin: tty, stdout: tty, env: {} })).toBe(true);
    expect(isInteractive({ stdin: {}, stdout: tty, env: {} })).toBe(false);
    expect(isInteractive({ stdin: tty, stdout: {}, env: {} })).toBe(false);
  });

  it.each(["CI", "AI_AGENT", "CLAUDECODE", "CODEX_SANDBOX"])(
    "is false when %s is set",
    (name) => {
      const read = (value: string) =>
        isInteractive({ stdin: tty, stdout: tty, env: { [name]: value } });
      expect(read("1")).toBe(false);
      expect(read("false")).toBe(true);
      expect(read("0")).toBe(true);
    },
  );
});
