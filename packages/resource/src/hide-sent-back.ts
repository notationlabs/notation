import { scrubError, valueScrubber } from "@notation/utils";

/**
 * Hides the text in `value` from an error. An update sends such a value back as
 * it was read, so deploy doesn't know whether it contains a secret, and the
 * provider can quote it when it refuses the request.
 */
export function hideSentBack<T>(error: T, value: unknown): T {
  const texts = new Set<string>();
  const collect = (part: unknown): void => {
    if (typeof part === "string") {
      texts.add(part);
      // A provider can quote one line of a script. A short line can be any word.
      for (const line of part.split("\n")) {
        if (line.trim().length >= 8) texts.add(line.trim());
      }
    } else if (part && typeof part === "object" && !ArrayBuffer.isView(part)) {
      for (const member of Object.values(part)) collect(member);
    }
  };
  collect(value);
  texts.delete("");
  return scrubError(error, valueScrubber(texts));
}
