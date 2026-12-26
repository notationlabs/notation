import { createInterface } from "node:readline";
import type { Readable } from "node:stream";
import { durableValueCodec } from "@notation/durable/runtime";
import { scrubSecretValues } from "@notation/utils";

export type Channel = {
  input: Readable;
  write: (line: string) => void;
};

/** One durable value per line. A failed request still gets exactly one reply. */
export async function serveRequests<Request>(
  { input, write }: Channel,
  answer: (request: Request) => Promise<unknown>,
) {
  for await (const line of createInterface({ input })) {
    let response: string;
    try {
      const decoded = durableValueCodec.decode(line);
      if (decoded.status === "invalid") {
        throw new Error(decoded.message);
      }
      const encoded = durableValueCodec.encode(
        await answer(decoded.value as Request),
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
