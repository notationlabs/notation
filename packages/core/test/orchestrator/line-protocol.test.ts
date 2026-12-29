import { PassThrough } from "node:stream";
import { serveRequests } from "src/orchestrator/line-protocol";
import { expect, it } from "vitest";

const later = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function replies(
  lines: string[],
  answer: (request: any) => Promise<unknown>,
) {
  const input = new PassThrough();
  input.end(lines.join("\n"));
  const written: string[] = [];
  await serveRequests(
    { input, write: (line) => written.push(line.trim()) },
    answer,
  );
  return written.map((line) => JSON.parse(line));
}

const wait = async ({ ms }: { ms: number }) => {
  await later(ms);
  if (ms === 20) throw new Error("20 is too long");
  return { waited: ms };
};

it("answers calls when they are ready, and other requests in their order", async () => {
  expect(
    await replies(
      [
        '{"call":1,"request":{"ms":60}}',
        '{"call":2,"request":{"ms":20}}',
        '{"call":3,"request":{"ms":1}}',
      ],
      wait,
    ),
  ).toEqual([
    { call: 3, answer: { waited: 1 } },
    { call: 2, error: "20 is too long" },
    { call: 1, answer: { waited: 60 } },
  ]);
  expect(await replies(['{"ms":30}', '{"ms":20}', '{"ms":1}'], wait)).toEqual([
    { waited: 30 },
    { error: "20 is too long" },
    { waited: 1 },
  ]);
});
