import { isNameSafe } from "@notation/utils";
import { expect, it } from "vitest";
import {
  ContributionConflictError,
  OutputRef,
  all,
  generatedNameBody,
  mergeContributions,
  text,
  type BaseResource,
} from "src";
import { sortContributions } from "src/contributions";
import { changedKeys } from "src/diff-params";
import { clearSensitiveValues, hideSensitive } from "src/sensitive-value";
import type { Schema } from "src/resource.schema";

// Blood and TypeScript share manifests and state, so they must compute these
// values alike. This test writes generated cases with the answers from
// TypeScript, and blood/packages/notation/agreement_tests.blood checks that
// Blood gives the same ones. After a deliberate change, run this file with -u,
// then the Blood tests.
const CORPUS = "../../../blood/packages/notation/agreement.jsonl";

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

// mulberry32, so that every run generates the same cases.
function random(seed: number) {
  return (bound: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % bound;
  };
}

const pick = random(2026);
const choose = <T>(items: readonly T[]): T => items[pick(items.length)]!;
const times = <T>(count: number, make: () => T): T[] =>
  Array.from({ length: count }, make);

const KEYS = ["a", "b", "name", "B", "10", "9", "a-b", "é", "\ue000", "😀"];
const SCALARS: Json[] = [
  null,
  true,
  false,
  0,
  1,
  -1,
  1.5,
  1e21,
  9007199254740991,
  "",
  "a",
  "b",
  "1",
  "null",
  'quote " and \\',
  "line\nbreak\t\u0001\u007f",
  "é",
  "\ue000",
  "😀",
];

function json(depth: number): Json {
  const shape = depth === 0 ? 0 : pick(4);
  if (shape < 2) return choose(SCALARS);
  if (shape === 2) return times(pick(3), () => json(depth - 1));
  return object(depth);
}

function object(depth: number): { [key: string]: Json } {
  return Object.fromEntries(
    times(pick(4), () => [choose(KEYS), json(depth - 1)]),
  );
}

const ref = (marker: string): Json => ({
  [marker]: {
    resource: choose(["queue:a", "queue:b"]),
    name: choose(["Arn", "Url"]),
  },
});

/** A value as it is in a Blood manifest, with refs in place of some members. */
function wire(depth: number): Json {
  switch (pick(8)) {
    case 0:
      return ref("$output");
    case 1:
      return ref(choose(["$state", "$credential"]));
    case 2:
      return {
        $text: [choose(["", "https://"]), ref("$output"), choose(["/x", ""])],
      };
    case 3:
      return { $derived: { input: times(1 + pick(2), () => ref("$output")) } };
    default:
      if (depth === 0) return choose(SCALARS);
      return pick(2)
        ? times(pick(3), () => wire(depth - 1))
        : Object.fromEntries(
            times(1 + pick(3), () => [choose(KEYS), wire(depth - 1)]),
          );
  }
}

/** The refs that packages/cli/src/blood.ts makes from a manifest. */
function declared(value: any): any {
  if (Array.isArray(value)) return value.map(declared);
  if (value === null || typeof value !== "object") return value;
  for (const kind of ["output", "state", "credential"] as const) {
    const of = value[`$${kind}`];
    if (of) {
      const resource = { id: of.resource } as BaseResource;
      return new OutputRef(resource, [of.name], kind as "output");
    }
  }
  if (value.$derived) return all(value.$derived.input.map(declared));
  if (value.$text) {
    return value.$text.reduce(
      (prefix: any, part: any) => text`${prefix}${declared(part)}`,
      "",
    );
  }
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, declared(item)]),
  );
}

function names() {
  const ids = [
    "aws:lambda:orders:role",
    "cloudflare:worker:a--b",
    "aws:sqs-queue:Orders_New",
    "cloudflare:account-token:x",
    "aws:api:x:-",
    "cloudflare:worker:É!!",
    `aws:lambda:${"long-name-".repeat(8)}`,
  ];
  const rules = [
    { prefix: "", max: 64, ending: "" },
    { prefix: "", max: 80, ending: ".fifo" },
    { prefix: "/aws/lambda/", max: 512, ending: "" },
    { prefix: "", max: 120, ending: "" },
    { prefix: "", max: 30, ending: "" },
  ];
  return ids.flatMap((id) =>
    rules.map((rule) => ({
      id,
      rule: { param: "Name", ...rule },
      body: generatedNameBody(
        { app: "my-shop", stage: "pr-12" },
        id,
        {
          maxLength: rule.max,
          prefix: rule.prefix,
        },
        9 + rule.ending.length,
      ),
    })),
  );
}

function ids() {
  const parts = [
    "a",
    "Z",
    "0",
    "-",
    "_",
    ":",
    " ",
    ".",
    "é",
    "\n",
    "aaaaaaaaaa",
  ];
  const cases = ["", "a".repeat(64), "a".repeat(65), "-", "_"];
  cases.push(
    ...times(60, () => times(1 + pick(8), () => choose(parts)).join("")),
  );
  return cases.map((id) => ({ id, valid: isNameSafe(id) }));
}

function sorted() {
  return times(150, () => {
    const parts = times(2 + pick(4), () => wire(2));
    const items = parts.map((part, index) => ({
      part,
      value: declared(part),
      // Equal contributions keep their order.
      contributor: () => String(index),
    }));
    return {
      parts,
      sorted: sortContributions(items, (item) => item.value).map(
        (item) => item.part,
      ),
    };
  });
}

function merged() {
  return times(200, () => {
    const parts = times(2 + pick(2), () => object(2));
    const context = { resourceId: "r", param: "Value", contributors: [] };
    try {
      return { parts, value: mergeContributions<Json>(parts as any, context) };
    } catch (error) {
      if (!(error instanceof ContributionConflictError)) throw error;
      return { parts, conflict: error.path.replace(/^Value\.?/, "") };
    }
  });
}

function changed() {
  return times(300, () => {
    const before = json(2);
    // Two independent values are rarely the same.
    const after = pick(2) ? json(2) : JSON.parse(JSON.stringify(before));
    return {
      before,
      after,
      same: changedKeys({ value: before }, { value: after }).length === 0,
    };
  });
}

/** The records of a sensitive field, without values from an earlier case. */
function hidden() {
  const paths = [
    { path: [] },
    { path: ["*"] },
    { path: ["a", "*"] },
    { path: ["*", "name"] },
    { path: ["*"], except: ["a", "b"] },
    { path: ["a", "*"], except: ["name"] },
  ];
  const unknown = { $unknown: "after-apply" };
  const credential = {
    $credential: { resource: "test:token:t", name: "Value", version: "1" },
  };
  const values: Json[] = [
    "text",
    0,
    -0.5,
    1e-7,
    1.5e300,
    123456789012345680000,
    "\b\f\v\u2028/",
    { 10: 1, 9: 2, b: 3, a: 4, "01": 5 },
    ["same", "same"],
    [unknown, "known", null],
    { a: unknown, b: ["known", credential] },
    unknown,
    credential,
    { a: { $unknown: "after-apply" }, name: { a: "x", name: "y" } },
  ];
  // Each hash takes about 20 ms, so there are fewer of these cases.
  values.push(...times(45, () => json(2)));
  values.push({ a: { "~physicalName": "Name" } });
  return values.map((value, index) => {
    const sensitive = [paths[index % paths.length]!];
    if (index % 4 === 0) sensitive.push(choose(paths));
    const schema = {
      Field: { propertyType: "param", presence: "required", sensitive },
    } as unknown as Schema;
    const id = choose(["test:item:a", "test:item:é"]);
    clearSensitiveValues();
    const { Field } = hideSensitive(
      { qualifiedId: id, schema },
      { Field: value },
    );
    return { id, paths: sensitive, value, hidden: Field };
  });
}

it("matches the answers that the Blood tests expect", async () => {
  const corpus = {
    names: names(),
    ids: ids(),
    sorted: sorted(),
    merged: merged(),
    changed: changed(),
    hidden: hidden(),
  };
  const lines = Object.entries(corpus).flatMap(([section, cases]) =>
    cases.map((item) => JSON.stringify({ section, ...item })),
  );
  await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot(CORPUS);
});
