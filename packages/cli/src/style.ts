import { styleText } from "node:util";

type Format = Parameters<typeof styleText>[0];

/**
 * Returns a function that styles text for `stream`. It leaves the text plain
 * when the stream isn't a terminal or NO_COLOR is set.
 */
export function styler(stream: NodeJS.WritableStream = process.stdout) {
  return (format: Format, text: string) =>
    styleText(format, text, { stream: stream as NodeJS.WriteStream });
}

export type Style = ReturnType<typeof styler>;
