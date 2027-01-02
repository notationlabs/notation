import { createHash } from "node:crypto";
import { sortedJson } from "@notation/utils";

/**
 * Returns the hash of a text, such as a document. It is the same for a JSON text
 * with other white space or another order of its keys, and for a text with other
 * line ends, because AWS can return the text in such a form.
 */
export function contentHash(content: string, format: string): string {
  let text = content.replaceAll("\r\n", "\n").trimEnd();
  if (format === "JSON") {
    try {
      text = sortedJson.encode(JSON.parse(content));
    } catch {
      // AWS refuses the document, and says what is wrong.
    }
  }
  return createHash("sha256").update(text).digest("hex");
}
