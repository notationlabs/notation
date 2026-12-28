import { emitKeypressEvents, type Key } from "node:readline";
import type { ReadStream } from "node:tty";
import { styler } from "./style";

/** How long keys are ignored for before the question appears, in ms. */
const DRAIN_TIME = 50;

const otherAnswerKeys = ["left", "right", "up", "down", "tab"];

export type ConfirmOptions = {
  input?: ReadStream;
  output?: NodeJS.WritableStream & { columns?: number };
};

/**
 * Asks a yes/no question with No selected, and resolves with the answer.
 * Ctrl-C and the end of the input count as No. Call it only when
 * `isInteractive` is true, because it needs a terminal.
 */
export async function confirm(
  question: string,
  { input = process.stdin, output = process.stdout }: ConfirmOptions = {},
): Promise<boolean> {
  const style = styler(output);
  let yes = false;

  const option = (label: string, selected: boolean) =>
    selected
      ? `${style("green", "●")} ${style("bold", label)}`
      : style("dim", `○ ${label}`);
  const options = () =>
    `  ${option("Yes", yes)} ${style("dim", "/")} ${option("No", !yes)}`;
  const title = (symbol: string) => `${symbol} ${style("bold", question)}\n`;

  const wasRaw = input.isRaw;
  emitKeypressEvents(input);
  input.setRawMode(true);
  input.resume();

  // A key that was pressed before the question appeared isn't an answer to it.
  const ignore = () => {};
  input.on("keypress", ignore);
  await new Promise((resolve) => setTimeout(resolve, DRAIN_TIME));
  input.off("keypress", ignore);

  output.write(`${title(style("cyan", "?"))}${options()}`);

  const answer = await new Promise<boolean>((resolve) => {
    const finish = (value: boolean) => {
      input.off("keypress", onKey);
      input.off("end", onEnd);
      input.off("close", onEnd);
      resolve(value);
    };
    const onEnd = () => finish(false);
    const onKey = (_text: string | undefined, key: Key) => {
      if (key.ctrl && (key.name === "c" || key.name === "d")) {
        return finish(false);
      }
      if (key.name === "return" || key.name === "enter") return finish(yes);
      if (key.name === "y") yes = true;
      else if (key.name === "n") yes = false;
      else if (key.name && otherAnswerKeys.includes(key.name)) yes = !yes;
      else return;
      output.write(`\r\x1b[2K${options()}`);
    };
    input.on("keypress", onKey);
    input.on("end", onEnd);
    input.on("close", onEnd);
  });

  input.setRawMode(wasRaw);
  input.pause();
  yes = answer;
  if (yes) {
    // A long question can take several rows.
    const rows = Math.ceil((question.length + 2) / (output.columns || 80));
    output.write(`\x1b[${rows}A\r${title(style("green", "✓"))}`);
  }
  output.write(`\r\x1b[2K${options()}\n\n`);
  return answer;
}
