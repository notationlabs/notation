import { styleText } from "node:util";
import { afterEach, expect, it } from "vitest";
import { detailBlock } from "../../src/render/diff";
import type { Style } from "../../src/style";

const colour: Style = (format, text) =>
  styleText(format, text, { validateStream: false });
const { getColorDepth } = process.stdout;

afterEach(() => {
  process.stdout.getColorDepth = getColorDepth;
});

const removed = () =>
  detailBlock(colour, [{ kind: "removed", text: "Timeout: 30" }])[1]!;

it("sets the text colour with the background, for light terminals", () => {
  process.stdout.getColorDepth = () => 24;
  expect(removed()).toContain("\x1b[38;2;225;225;225;48;2;66;42;38m Timeout");
});

it("uses no background without 24-bit colour", () => {
  process.stdout.getColorDepth = () => 8;
  expect(removed()).toBe("  \x1b[31m- Timeout: 30\x1b[39m");
});
