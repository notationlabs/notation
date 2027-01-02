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

it("fails if an answer has no list, unless the service leaves out an empty one", async () => {
  const search = (entries: [] | null | undefined, needsList: boolean) =>
    findEntry(
      async () => ({ entries }),
      () => [],
      ["a"],
      { needsList },
    );
  expect(await search(undefined, false)).toBeUndefined();
  expect(await search(null, true)).toBeUndefined();
  expect(await search([], true)).toBeUndefined();
  await expect(search(undefined, true)).rejects.toThrow("has no list");
});

it("fails if the entry has its parent in another form than the request", async () => {
  const search = (wanted: string[], sent: number[]) =>
    findEntry(
      async () => ({ entries: [["org_1", "t1"]] }),
      (entry) => entry,
      wanted,
      { sent },
    );
  await expect(search(["my-org", "t1"], [0])).rejects.toThrow("Use that form");
  expect(await search(["my-org", "t2"], [0])).toBeUndefined();
  // The list also has the entries of other parents.
  expect(await search(["my-org", "t1"], [])).toBeUndefined();
  expect(await search(["my-org", "t2"], [0, 1])).toBeUndefined();
});
