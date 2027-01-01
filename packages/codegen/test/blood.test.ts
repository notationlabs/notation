import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { bloodSdk } from "@notation/blueprints-blood";
import { afterEach, beforeEach, expect, it } from "vitest";
import { bloodResource, callsOf, portablePattern } from "../src/blood.ts";
import { loadBlueprint, type Blueprint } from "../src/blueprint.ts";
import type { Decisions } from "../src/decisions.ts";
import { generate } from "../src/draft.ts";
import { generateBlood } from "../src/generate.ts";

const repo = join(import.meta.dirname, "../../..");
const installed =
  "packages/cloudflare/node_modules/@notation/blueprints-cloudflare";
const tunnels = "packages/cloudflare/src/resources/tunnels";
const read = (path: string) =>
  JSON.parse(readFileSync(join(repo, tunnels, path), "utf8")) as Decisions;
const route = loadBlueprint(join(repo, installed, "tunnels/route.json"));
const spec = read("tunnel-route.resource.json");

function blood(blueprint: Blueprint, decisions: Decisions) {
  const { plan } = generate(blueprint, decisions);
  const service = blueprint.id.split("/").slice(0, 2).join("/");
  const sdk = bloodSdk({
    blueprints: [blueprint],
    calls: { [service]: callsOf(plan) },
  });
  const { files } = bloodResource(plan, sdk.functions.get(service)!);
  return [...files.values()].join("\n");
}

it("sends the value that clears an option, and reads null as its default", () => {
  const code = blood(
    loadBlueprint(join(repo, installed, "tunnels/hostname-route.json")),
    read("tunnel-hostname-route.resource.json"),
  );
  expect(code).toContain(
    'comment: .Some(notation.cloudflare.param(i, "Comment").as_str() ?? "")',
  );
  expect(code).toContain('notation.value(found.comment ?? "")');
});

it("counts only a 404 that the blueprint doesn't explain as missing", () => {
  const b = structuredClone(route);
  const call = b.calls.find((call) => call.name.startsWith("GET "))!;
  b.errors = b.errors!.filter(
    (error) => error.kind !== "not found" || !error.calls?.includes(call.name),
  );
  expect(blood(b, spec)).toContain(
    "if error.matched.is_none() && error.status == .Some(404) {",
  );
});

it("keeps the values of an enum that aren't in kebab case", () => {
  const b = structuredClone(route);
  const comment = b.fields.find((field) => field.name === "comment")!;
  comment.type = "enum";
  comment.values = ["lets_encrypt", "in-house"];
  const enumSpec = {
    ...spec,
    fields: { ...spec.fields, comment: { required: true as const } },
  };
  expect(blood(b, enumSpec)).toContain(
    [
      "{",
      '    @std.Json(rename: "lets_encrypt")',
      "    LetsEncrypt",
      "    InHouse",
      "}",
    ].join("\n"),
  );
  comment.values = ["1.0", "1.1"];
  expect(() => blood(b, enumSpec)).toThrow("can't be variants");
});

it.each<[string, (b: Blueprint, s: Decisions) => void]>([
  ["a resource marked untested", (_, s) => (s.level = "untested")],
  ["deletionRefused", (_, s) => (s.deletionRefused = "Remove its clients.")],
  ["outputs other than the key", (_, s) => (s.outputs = ["created_at"])],
  [
    "of the type list<string>",
    (b) =>
      (b.fields.find((field) => field.name === "comment")!.type =
        "list<string>"),
  ],
])("refuses what it can't write in Blood: %s", (reason, change) => {
  const blueprint = structuredClone(route);
  const decisions = structuredClone(spec);
  change(blueprint, decisions);
  expect(() => blood(blueprint, decisions)).toThrow(reason);
});

it("rewrites a pattern so that it means the same in Blood", () => {
  expect(portablePattern(String.raw`^\d+[\w-.[]\.(?:a|b).$`)).toBe(
    String.raw`^[0-9]+[_A-Za-z0-9-.\[]\.(?:a|b)[^\r\n]\z`,
  );
  for (const pattern of [
    String.raw`\s`,
    String.raw`[.-\w]`,
    "[]",
    "(?<n>a)",
    "é",
  ]) {
    expect(() => portablePattern(pattern)).toThrow("Blood can");
  }
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "generate-blood-"));
  for (const path of [installed, tunnels]) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
  }
  symlinkSync(join(repo, installed), join(dir, installed));
  mkdirSync(join(dir, tunnels));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("writes the resources that opt in, and removes them when they opt out", () => {
  const file = join(dir, tunnels, "tunnel-route.resource.json");
  const code = join(
    dir,
    "blood/packages/notation/cloudflare/tunnels/tunnel_route.blood",
  );
  const { blood: _, ...without } = spec;
  writeFileSync(file, JSON.stringify(without));
  expect(generateBlood(dir, false)()).toEqual([]);

  writeFileSync(file, JSON.stringify(spec));
  expect(() => generateBlood(dir, true)).toThrow("Out of date");
  expect(existsSync(code)).toBe(false);
  generateBlood(dir, false)();
  expect(readFileSync(code, "utf8")).toContain("pub fn tunnel_route(");
  expect(generateBlood(dir, true)()).toEqual([]);

  writeFileSync(file, JSON.stringify(without));
  expect(() => generateBlood(dir, true)).toThrow("Out of date");
  generateBlood(dir, false)();
  expect(existsSync(code)).toBe(false);
});

it("leaves hand-written Blood alone", () => {
  const code = join(
    dir,
    "blood/packages/notation/cloudflare/tunnels/tunnel_route.blood",
  );
  mkdirSync(dirname(code), { recursive: true });
  writeFileSync(code, "namespace notation.cloudflare\n");
  writeFileSync(
    join(dir, tunnels, "tunnel-route.resource.json"),
    JSON.stringify(spec),
  );
  expect(() => generateBlood(dir, false)).toThrow("hand-written");
  expect(readFileSync(code, "utf8")).toBe("namespace notation.cloudflare\n");
});
