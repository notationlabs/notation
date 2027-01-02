import { expect, it } from "vitest";
import { findEntry } from "../src/find-entry";

const find = (more: boolean | null, name: string) =>
  findEntry(
    async () => ({ entries: [{ name: "a" }], more }),
    (entry) => [entry.name],
    [name],
  );

it("fails if the resource isn't among the entries of an incomplete list", async () => {
  expect(await find(true, "a")).toEqual({ name: "a" });
  await expect(find(true, "b")).rejects.toThrow("has more entries");
  expect(await find(false, "b")).toBeUndefined();
  expect(await find(null, "b")).toBeUndefined();
});
