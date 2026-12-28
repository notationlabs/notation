import { PassThrough } from "node:stream";
import type { ReadStream } from "node:tty";
import { describe, expect, it, vi } from "vitest";
import { confirm } from "../src/confirm";

const left = "\x1b[D";
const right = "\x1b[C";
const up = "\x1b[A";
const down = "\x1b[B";

function terminal() {
  const input = Object.assign(new PassThrough(), {
    isRaw: false,
    setRawMode: vi.fn(),
  });
  const output = new PassThrough();
  let text = "";
  output.on("data", (chunk) => (text += chunk));
  const asked = () => vi.waitFor(() => expect(text).toContain("Destroy?"));
  const ask = () =>
    confirm("Destroy?", { input: input as unknown as ReadStream, output });
  return { input, asked, ask, text: () => text };
}

async function answer(...keys: string[]) {
  const { input, asked, ask } = terminal();
  const result = ask();
  await asked();
  for (const key of keys) input.write(key);
  return result;
}

describe("confirm", () => {
  it("answers No unless Yes is selected", async () => {
    expect(await answer("\r")).toBe(false);
  });

  it.each([left, right, up, down, "\t"])("switches with %j", async (key) => {
    expect(await answer(key, "\r")).toBe(true);
    expect(await answer(key, key, "\r")).toBe(false);
  });

  it("selects with y and n, and waits for Enter", async () => {
    expect(await answer("y", "\r")).toBe(true);
    expect(await answer("y", "n", "\r")).toBe(false);
  });

  it("answers No on Ctrl-C, even with Yes selected", async () => {
    expect(await answer("y", "\x03")).toBe(false);
  });

  it("answers No when the input ends", async () => {
    const { input, asked, ask } = terminal();
    const result = ask();
    await asked();
    input.write("y");
    input.end();
    expect(await result).toBe(false);
  });

  it("ignores keys that were pressed before the question appeared", async () => {
    const { input, asked, ask } = terminal();
    input.write("y\r");
    const result = ask();
    await asked();
    input.write("\r");
    expect(await result).toBe(false);
  });

  it("leaves the answer on the screen and restores the terminal", async () => {
    const { input, asked, ask, text } = terminal();
    const result = ask();
    await asked();
    input.write("y\r");
    await result;
    expect(text().split("\r\x1b[2K").at(-1)).toBe("  ● Yes / ○ No\n\n");
    expect(input.setRawMode.mock.calls).toEqual([[true], [false]]);
  });

  it("gives the question a tick once the answer is Yes", async () => {
    const { input, asked, ask, text } = terminal();
    const result = ask();
    await asked();
    input.write("y\r");
    await result;
    expect(text()).toMatch(/\x1b\[1A\r✓ Destroy\?\n/);
  });
});
