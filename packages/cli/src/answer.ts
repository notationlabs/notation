import type { ResourceAnswerer } from "@notation/core";
import { closeSync, openSync, writeSync } from "node:fs";
import { emitKeypressEvents, type Key } from "node:readline";
import { ReadStream } from "node:tty";
import type { Screen } from "./render/screen";
import { styler } from "./style";

/** How long keys are ignored for before the question appears, in ms. */
const DRAIN_TIME = 50;

type AnswererOptions = {
  /** Called before each prompt. `input` is stdin, unless it returns another. */
  pause: () => ReturnType<Screen["pause"]> & { input?: ReadStream };
  /** Ends the question when the run stops. */
  signal?: AbortSignal;
  /** Called on Ctrl-C, which the terminal sends as a key during a prompt. */
  interrupt?: () => void;
};

/** Does what the terminal does for Ctrl-C when there is no prompt. */
const interruptGroup = () => void process.kill(0, "SIGINT");

/**
 * Answers the requests in a process of the Blood CLI, whose stdin and stdout
 * carry the protocol. Blood clears its own view first.
 */
export function answerAtTerminal(): ResourceAnswerer {
  const ended = new AbortController();
  process.stdin.once("end", () => ended.abort());
  return createAnswerer({
    signal: ended.signal,
    pause() {
      const input = new ReadStream(openSync("/dev/tty", "r"));
      const output = openSync("/dev/tty", "w");
      return {
        input,
        write: (text) => writeSync(output, text),
        resume() {
          input.destroy();
          closeSync(output);
        },
      };
    },
  });
}

type Question = Parameters<ResourceAnswerer>[0];

/**
 * Answers the requests of resources with a prompt in the terminal. Resources
 * that ask at the same time get their prompts one after the other. Ctrl-C
 * stops the deploy, and declines the current request and every later one.
 */
export function createAnswerer({
  pause,
  signal,
  interrupt = interruptGroup,
}: AnswererOptions): ResourceAnswerer {
  let previous: Promise<unknown> = Promise.resolve();
  let stopped = false;
  return (question) => {
    const next = previous.then(async () => {
      if (stopped || signal?.aborted) {
        return { kind: "declined", reason: "The deploy was stopped." } as const;
      }
      const { input = process.stdin, write, resume } = pause();
      try {
        write(questionText(question));
        const value = await readSecret(input, write, interrupt, signal);
        if (value === undefined) {
          stopped = true;
          return {
            kind: "declined",
            reason: "The deploy was stopped.",
          } as const;
        }
        return value
          ? ({ kind: "answer", value } as const)
          : ({ kind: "declined" } as const);
      } finally {
        resume();
      }
    });
    previous = next.catch(() => {});
    return next;
  };
}

function questionText({ resourceId, page, instructions, problem }: Question) {
  const style = styler();
  return [
    `${style("cyan", "?")} ${style("bold", resourceId)}`,
    ...(problem ? [`  ${style("red", problem)}`] : []),
    `  ${instructions}`,
    `  ${style("cyan", page)}`,
    `  ${style("dim", "Paste the value and press Enter. Leave it empty to stop this resource.")}`,
    "  > ",
  ]
    .join("\n")
    .replaceAll("\n", "\r\n");
}

/**
 * Reads a line, and shows a dot for each of its first characters. Returns
 * undefined on Ctrl-C, when the input ends and when `signal` aborts.
 */
async function readSecret(
  input: ReadStream,
  write: (text: string) => void,
  interrupt: () => void,
  signal: AbortSignal | undefined,
): Promise<string | undefined> {
  const wasRaw = input.isRaw;
  emitKeypressEvents(input);
  input.setRawMode(true);
  input.resume();
  // A key that was pressed before the question appeared isn't an answer to it.
  const ignore = () => {};
  input.on("keypress", ignore);
  await new Promise((resolve) => setTimeout(resolve, DRAIN_TIME));
  input.off("keypress", ignore);

  let value = "";
  // A long value would wrap, and the line could then not be redrawn.
  const draw = () =>
    write(`\r\x1b[2K  > ${"•".repeat(Math.min(value.length, 40))}`);
  try {
    return await new Promise<string | undefined>((resolve) => {
      const finish = (answer: string | undefined) => {
        input.off("keypress", onKey);
        input.off("end", onEnd);
        input.off("close", onEnd);
        signal?.removeEventListener("abort", onEnd);
        resolve(answer);
      };
      const onEnd = () => finish(undefined);
      const onKey = (text: string | undefined, key: Key) => {
        if (key.ctrl && (key.name === "c" || key.name === "d")) {
          interrupt();
          return onEnd();
        }
        if (key.name === "return" || key.name === "enter") {
          return finish(value.trim());
        }
        if (key.name === "backspace") value = value.slice(0, -1);
        else if (key.ctrl && key.name === "u") value = "";
        else if (text && !key.ctrl && !key.meta && text >= " ") value += text;
        else return;
        draw();
      };
      input.on("keypress", onKey);
      input.on("end", onEnd);
      input.on("close", onEnd);
      if (signal?.aborted) return onEnd();
      signal?.addEventListener("abort", onEnd, { once: true });
    });
  } finally {
    input.setRawMode(wasRaw);
    input.pause();
    write("\r\n\r\n");
  }
}
