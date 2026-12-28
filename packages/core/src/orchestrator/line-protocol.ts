import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { durableValueCodec } from "@notation/durable/runtime";
import type { OperationEvent, SourceNoticeEvent } from "@notation/reconciler";
import { scrubSecretValues } from "@notation/utils";

export type Channel = {
  input: Readable;
  write: (line: string) => void;
};

/** A notice can arrive before the reply, for example while a vault waits
 * for approval. It never contains the operation's result. */
export function writeNotice(
  write: Channel["write"] | undefined,
  event: OperationEvent | SourceNoticeEvent,
) {
  if (!write) return;
  const notice = { ...event };
  if ("message" in notice) notice.message = scrubSecretValues(notice.message);
  if ("errorMessage" in notice && notice.errorMessage !== undefined) {
    notice.errorMessage = scrubSecretValues(notice.errorMessage);
  }
  if ("issues" in notice) {
    notice.issues = notice.issues.map((issue) => scrubSecretValues(issue));
  }
  write(`${JSON.stringify({ notice })}\n`);
}

/** One durable value per line. A failed request still gets exactly one reply. */
export async function serveRequests<Request>(
  { input, write }: Channel,
  answer: (
    request: Request,
    ask: (question: unknown) => Promise<string>,
  ) => Promise<unknown>,
) {
  const lines = createInterface({ input })[Symbol.asyncIterator]();
  async function ask(question: unknown) {
    write(JSON.stringify(question) + "\n");
    const reply = await lines.next();
    if (!reply.done) {
      const decoded = durableValueCodec.decode(reply.value);
      if (decoded.status !== "invalid" && typeof decoded.value === "string") {
        return decoded.value;
      }
    }
    throw new Error(
      "The Blood CLI did not answer the credential request. Check that both CLI versions match and retry.",
    );
  }
  for await (const line of lines) {
    let response: string;
    try {
      const decoded = durableValueCodec.decode(line);
      if (decoded.status === "invalid") {
        throw new Error(decoded.message);
      }
      const encoded = durableValueCodec.encode(
        await answer(decoded.value as Request, ask),
      );
      if (encoded.status === "invalid") {
        throw new Error(encoded.message);
      }
      response = encoded.canonical;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      response = JSON.stringify({ error: scrubSecretValues(message) });
    }
    write(`${response}\n`);
  }
}
