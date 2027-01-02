import { expect, it, vi } from "vitest";
import { findInPages } from "src/resources/utils/find-entry";

const find = (
  list: (number: number) => string[] | undefined,
  info: object | null,
) =>
  findInPages(
    async (number) => ({ entries: list(number)?.map((id) => ({ id })), info }),
    (entry) => [entry.id],
    ["b"],
  );

it("finds the entry on any page", async () => {
  const pages = [["a"], ["b"]];
  const list = (number: number) => pages[number - 1];
  expect(await find(list, { total_pages: 2 })).toEqual({ id: "b" });
  expect(await find(list, { total_count: 2, per_page: 1 })).toEqual({
    id: "b",
  });
  expect(await find(list, { total_pages: 1 })).toBeUndefined();
});

it("fails if Cloudflare doesn't say how many pages there are", async () => {
  await expect(find(() => ["a"], null)).rejects.toThrow("how many pages");
});

it("searches again for an entry that moved to an earlier page", async () => {
  const list = vi
    .fn<(number: number) => string[]>()
    .mockReturnValueOnce(["a"])
    .mockReturnValueOnce([])
    .mockReturnValueOnce(["b"]);
  expect(await find(list, { total_pages: 2 })).toEqual({ id: "b" });
  expect(list.mock.calls).toEqual([[1], [2], [1]]);
});

it("searches again if the list shrinks to one page during the search", async () => {
  const pages = [["a"], [], ["b"]];
  const list = vi.fn(async (_number: number) => ({
    entries: pages.shift()!.map((id) => ({ id })),
    info: { total_pages: list.mock.calls.length === 1 ? 2 : 1 },
  }));
  expect(await findInPages(list, (entry) => [entry.id], ["b"])).toEqual({
    id: "b",
  });
  expect(list.mock.calls).toEqual([[1], [2], [1]]);
});

it("doesn't read a single page twice", async () => {
  const list = vi.fn(() => ["a"]);
  await find(list, { total_pages: 1 });
  expect(list).toHaveBeenCalledTimes(1);
});
