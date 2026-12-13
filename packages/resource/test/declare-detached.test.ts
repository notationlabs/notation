import { expect, it } from "vitest";
import {
  collectResourceGraph,
  declareDetached,
  getActiveResourceCollection,
  onEvaluationEnd,
} from "src";

it("restores the collection that was active before it, with no await between", async () => {
  await collectResourceGraph(async () => {
    const outer = getActiveResourceCollection();
    const inner = declareDetached(() => getActiveResourceCollection());
    expect(inner).not.toBe(outer);
    expect(inner?.declarationChecks).toBe(false);
    expect(getActiveResourceCollection()).toBe(outer);
  });
  expect(declareDetached(() => 1)).toBe(1);
  expect(getActiveResourceCollection()).toBeUndefined();
});

it("refuses an onEvaluationEnd callback", () => {
  expect(() => declareDetached(() => onEvaluationEnd(() => {}))).toThrow(
    /cannot run onEvaluationEnd callbacks/,
  );
  expect(getActiveResourceCollection()).toBeUndefined();
});

it("refuses an async function", () => {
  expect(() => declareDetached(async () => {})).toThrow(/synchronous/);
  expect(getActiveResourceCollection()).toBeUndefined();
});
