import { expect, it } from "vitest";
import {
  allTags,
  replaceTags,
  tagList,
  tagMap,
  tagsOfList,
  tagsOfMap,
  tagSpecifications,
  tagTarget,
} from "src/resources/utils/tags";

it("removes tags before it adds the new and changed ones", async () => {
  const calls: unknown[] = [];
  const api = {
    untag: async (keys: string[]) => calls.push(["untag", keys]),
    tag: async (tags: Record<string, string>) => calls.push(["tag", tags]),
  };
  await replaceTags(
    { same: "1", changed: "1", old: "1" },
    { same: "1", changed: "2", new: "1" },
    api,
  );
  expect(calls).toEqual([
    ["untag", ["old"]],
    ["tag", { changed: "2", new: "1" }],
  ]);
  calls.length = 0;
  await replaceTags({ same: "1" }, { same: "1" }, api);
  expect(calls).toEqual([]);
});

it("reads every page, without the tags that only AWS can set", async () => {
  const pages = [
    {
      tags: [
        { k: "aws:stack", v: "1" },
        { k: "a", v: "1" },
      ],
      next: "2",
    },
    { tags: [{ k: "b" }], next: "" },
  ];
  const tags = await allTags(async (token) => {
    const page = pages[token ? 1 : 0]!;
    return { tags: tagsOfList(page.tags, "k", "v"), next: page.next };
  });
  expect(tags).toEqual({ a: "1", b: "" });
  expect(tagsOfMap({ "aws:stack": "1", a: "1" })).toEqual({ a: "1" });
});

it("stops if the pages of the tags repeat", async () => {
  const next: Record<string, string> = { "": "a", a: "b", b: "a" };
  await expect(
    allTags(async (token = "") => ({ tags: {}, next: next[token] })),
  ).rejects.toThrow("same page");
});

it("leaves empty tags out of a create", () => {
  expect(tagList({}, "Key", "Value")).toBeUndefined();
  expect(tagMap({})).toBeUndefined();
  expect(tagSpecifications({}, "vpc")).toBeUndefined();
  expect(tagSpecifications({ a: "1" }, "vpc")).toEqual([
    { ResourceType: "vpc", Tags: [{ Key: "a", Value: "1" }] },
  ]);
});

it("refuses to change tags without the ARN", () => {
  expect(() => tagTarget(undefined, "Arn")).toThrow("no Arn");
});
