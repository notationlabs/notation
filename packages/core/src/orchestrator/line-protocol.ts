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

/** A request whose reply can come after the reply to a later request. */
type Call<Request> = { call: number; request: Request };

/**
 * One durable value per line. A failed request still gets exactly one reply.
 *
 * A request is answered before the next one is read, unless it is in a
 * `Call`. Calls run at the same time, and the number of the call is in the
 * reply, as `{ call, answer }` or `{ call, error }`. A call can't use `ask`.
 */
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
  const calls = new Set<Promise<void>>();
  for await (const line of lines) {
    const decoded = durableValueCodec.decode(line);
    if (decoded.status !== "invalid" && isCall<Request>(decoded.value)) {
      const { call, request } = decoded.value;
      const reply = respond(() => answer(request, ask)).then((response) => {
        const result = response.answer
          ? `"answer":${response.answer}`
          : `"error":${JSON.stringify(response.error)}`;
        write(`{"call":${call},${result}}\n`);
        calls.delete(reply);
      });
      calls.add(reply);
      continue;
    }
    const response = await respond(() => {
      if (decoded.status === "invalid") throw new Error(decoded.message);
      return answer(decoded.value as Request, ask);
    });
    write(`${response.answer ?? JSON.stringify(response)}\n`);
  }
  await Promise.all(calls);
}

function isCall<Request>(value: unknown): value is Call<Request> {
  return typeof value === "object" && value !== null && "call" in value;
}

/** Encodes the answer, or returns the message of what went wrong. */
async function respond(
  answer: () => Promise<unknown>,
): Promise<
  { answer: string; error?: never } | { answer?: never; error: string }
> {
  try {
    const encoded = durableValueCodec.encode(await answer());
    if (encoded.status === "invalid") throw new Error(encoded.message);
    return { answer: encoded.canonical };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { error: scrubSecretValues(message) };
  }
}
