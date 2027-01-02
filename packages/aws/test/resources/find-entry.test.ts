import { expect, it } from "vitest";
import { findEntry } from "src/resources/utils/find-entry";
import { withoutOutputs } from "src/resources/utils/without-outputs";

const find = (pages: string[][], name: string) =>
  findEntry(
    async (token) => {
      const at = Number(token ?? 0);
      const next = at + 1 < pages.length ? String(at + 1) : undefined;
      return { entries: pages[at]?.map((Name) => ({ Name })), next };
    },
    (entry) => [entry.Name],
    [name],
  );

it("finds the entry with the key on any page", async () => {
  expect(await find([["a"], ["b"]], "b")).toEqual({ Name: "b" });
  expect(await find([["a"], ["b"]], "c")).toBeUndefined();
  expect(await find([], "c")).toBeUndefined();
});

it("fails if the list can't show whether the resource exists", async () => {
  await expect(find([["a", "a"]], "a")).rejects.toThrow("Found 2");
  await expect(find([["name"]], "Name")).rejects.toThrow("as name");
  await expect(
    findEntry(
      async () => ({ entries: [], next: "same" }),
      () => [],
      ["a"],
    ),
  ).rejects.toThrow("same page");
  const next: Record<string, string> = { "": "a", a: "b", b: "a" };
  await expect(
    findEntry(
      async (token = "") => ({ entries: [], next: next[token] }),
      () => [],
      ["a"],
    ),
  ).rejects.toThrow("same page");
});

it("fails if a resource of another kind has the key", async () => {
  const read = (entries: string[], others: unknown[][]) =>
    findEntry(
      async () => ({ entries, others }),
      (entry) => [entry],
      ["a"],
    );
  await expect(read([], [["b"], ["A"]])).rejects.toThrow("another kind");
  expect(await read(["a"], [["b"]])).toBe("a");
  expect(await read([], [["b"]])).toBeUndefined();
});

it("fails if the call couldn't read the resource", async () => {
  const read = (key: string) =>
    findEntry(
      async (token) =>
        token
          ? { entries: ["b"] }
          : { entries: ["a"], next: "2", failures: [{ reason: "DENIED" }] },
      (entry) => [entry],
      [key],
    );
  expect(await read("b")).toBe("b");
  await expect(read("c")).rejects.toThrow(
    'Can\'t read c: [{"reason":"DENIED"}]',
  );
});

it("removes the members that only the service sets", () => {
  const value = { a: 1, next: 2, list: [{ b: 1, next: 2 }], map: null };
  expect(withoutOutputs(value, ["next", "list[].next", "map.next"])).toEqual({
    a: 1,
    list: [{ b: 1 }],
    map: null,
  });
  expect(withoutOutputs({ x: { b: 1, c: 2 } }, ["[].c"])).toEqual({
    x: { b: 1 },
  });
  expect(withoutOutputs(undefined, ["a"])).toBeUndefined();
});
