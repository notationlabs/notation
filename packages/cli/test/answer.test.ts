import { PassThrough } from "node:stream";
import type { ReadStream } from "node:tty";
import { expect, it, vi } from "vitest";
import { createAnswerer } from "../src/answer";

const question = {
  kind: "ask",
  resourceId: "app:token:ci",
  page: "https://example.org/tokens",
  instructions: "Create the token.",
} as const;

function terminal(signal?: AbortSignal) {
  const input = Object.assign(new PassThrough(), {
    isRaw: false,
    setRawMode: vi.fn(),
  });
  let text = "";
  const resume = vi.fn();
  const interrupt = vi.fn();
  const answer = createAnswerer({
    signal,
    interrupt,
    pause: () => ({
      input: input as unknown as ReadStream,
      write: (part) => void (text += part),
      resume,
    }),
  });
  const prompts = (count: number) =>
    vi.waitFor(() =>
      expect(text.split("Paste the value")).toHaveLength(count + 1),
    );
  // The prompt first ignores the keys that were pressed before it.
  const type = async (keys: string) => {
    await new Promise((resolve) => setTimeout(resolve, 80));
    input.write(keys);
  };
  return { input, answer, interrupt, prompts, type, resume, text: () => text };
}

it("returns the pasted value and never shows it", async () => {
  const { input, answer, prompts, type, resume, text } = terminal();
  const reply = answer({ ...question, problem: "The token is expired." });
  await prompts(1);
  await type(" s3cret-tokenX\x7f \r");
  expect(await reply).toEqual({ kind: "answer", value: "s3cret-token" });
  expect(text()).toContain("The token is expired.");
  expect(text()).toContain(question.page);
  expect(text()).not.toMatch(/s3c|tok?enX/);
  expect(input.setRawMode.mock.calls).toEqual([[true], [false]]);
  expect(resume).toHaveBeenCalledOnce();
});

it("asks for one value at a time, and an empty one declines only its own", async () => {
  const { answer, prompts, type, text } = terminal();
  const replies = [answer(question), answer({ ...question, resourceId: "b" })];
  await prompts(1);
  expect(text()).not.toContain(" b\r\n");
  await type("\r");
  expect(await replies[0]).toEqual({ kind: "declined" });
  await prompts(2);
  await type("two\r");
  expect(await replies[1]).toEqual({ kind: "answer", value: "two" });
});

it("stops the deploy on Ctrl-C, and declines the later questions", async () => {
  const { answer, interrupt, prompts, type, text } = terminal();
  const replies = [answer(question), answer(question)];
  await prompts(1);
  await type("half\x03");
  expect(await Promise.all(replies)).toMatchObject([
    { kind: "declined", reason: "The deploy was stopped." },
    { kind: "declined", reason: "The deploy was stopped." },
  ]);
  expect(interrupt).toHaveBeenCalledOnce();
  expect(text().split("Paste the value")).toHaveLength(2);
});

it("ends the question when the run stops", async () => {
  const stop = new AbortController();
  const { input, answer, prompts } = terminal(stop.signal);
  const reply = answer(question);
  await prompts(1);
  stop.abort();
  expect(await reply).toMatchObject({ kind: "declined" });
  expect(input.setRawMode).toHaveBeenLastCalledWith(false);
});
