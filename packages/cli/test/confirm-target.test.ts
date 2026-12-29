import { AwsTargetError } from "@notation/core";
import { beforeEach, expect, it, vi } from "vitest";
import { withConfirmedTarget } from "../src/confirm-target";

const target = "123456789012/eu-west-2";
const { question } = vi.hoisted(() => ({ question: vi.fn() }));
vi.mock("node:readline/promises", () => ({
  createInterface: () => ({ question, close() {} }),
}));

beforeEach(() => {
  question.mockReset();
  vi.stubEnv("CI", "");
  vi.spyOn(process.stderr, "write").mockReturnValue(true);
  setTerminal(true);
});

function setTerminal(isTTY: boolean) {
  for (const stream of [process.stdin, process.stderr]) {
    Object.defineProperty(stream, "isTTY", { value: isTTY, writable: true });
  }
}

const unconfirmed = () =>
  vi.fn(async (confirmed?: string) => {
    if (confirmed === target) return "deployed";
    throw new AwsTargetError("Where is it?", { confirm: target });
  });

it("runs again with the target that the user types", async () => {
  question.mockResolvedValue(`${target}\n`);
  const run = unconfirmed();
  expect(await withConfirmedTarget(undefined, run)).toBe("deployed");
  expect(run.mock.calls).toEqual([[undefined], [target]]);
});

it("stops on any other answer", async () => {
  question.mockResolvedValue("yes");
  const run = unconfirmed();
  await expect(withConfirmedTarget(undefined, run)).rejects.toThrow(
    "The target was not confirmed. Nothing has changed.",
  );
  expect(run).toHaveBeenCalledOnce();
});

it("doesn't ask without a terminal, in CI, or about another error", async () => {
  setTerminal(false);
  await expect(withConfirmedTarget(undefined, unconfirmed())).rejects.toThrow(
    "Where is it?",
  );
  setTerminal(true);
  vi.stubEnv("CI", "1");
  await expect(withConfirmedTarget(undefined, unconfirmed())).rejects.toThrow(
    "Where is it?",
  );
  vi.stubEnv("CI", "");
  await expect(
    withConfirmedTarget(undefined, async () => {
      throw new AwsTargetError("The wrong region");
    }),
  ).rejects.toThrow("The wrong region");
  expect(question).not.toHaveBeenCalled();
});
