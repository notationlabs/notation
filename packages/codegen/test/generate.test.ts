import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { loadBlueprint } from "../src/blueprint.ts";
import { generate } from "../src/draft.ts";
import { checkGenerated, generateFile } from "../src/generate.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const installed =
  "packages/cloudflare/node_modules/@notation/blueprints-cloudflare";
const app = loadBlueprint(join(repo, installed, "flagship/app.json"));
const spec = { blueprint: app.id, deletes: "flags" };

it("keeps every checked-in module reproducible", async () => {
  await checkGenerated(repo);
});

it("derives the key, client, default, update, clear and read from data", () => {
  const blueprint = structuredClone(app);
  const field = blueprint.fields.find((field) => field.name === "name")!;
  delete field.requiredBy;
  field.readWhenNeverSet = { value: "untitled" };
  const result = generate(blueprint, {
    ...spec,
    name: "FeatureApp",
    fields: { name: { name: "Title", clear: "untitled" } },
    outputs: ["created_at"],
  });
  expect(result.path).toBe("src/resources/flagship/feature-app.ts");
  expect(result.code).toContain("AppId: output.id");
  expect(result.code).toContain("AccountId: accountId()");
  expect(result.code).toContain('default: "untitled"');
  expect(result.code).toContain('name: params.Title ?? "untitled"');
  expect(result.code).toContain("Title: output.name");
  expect(result.code).toContain("CreatedAt: output.created_at");
  expect(result.code).toContain("readLag: 31");
  expect(result.code).toContain('deletes: "flags"');
  expect(result.code).not.toMatch(/TODO|UpdatedAt|untested: true/);
});

it("marks untested resources and keeps immutable inputs out of drift", () => {
  const kv = loadBlueprint(join(repo, installed, "kv/namespace.json"));
  const { code } = generate(kv, {
    blueprint: kv.id,
    level: "untested",
    deletes: "keys",
    fields: { jurisdiction: { rejectReplace: "Keep this jurisdiction." } },
  });
  expect(code).toContain("untested: true");
  expect(code).toContain("Untested. Replacement is disabled.");
  expect(code).toContain('rejectReplace: () => "Keep this jurisdiction."');
  expect(code).not.toContain("Jurisdiction: output.");
  expect(code).toContain('if (known?.kind === "already exists") throw error;');
  expect(code).not.toContain("find:");
});

it("refuses unresolved choices, unsafe creates, and multi-step operations", () => {
  expect(() => generate(app, { ...spec, name: "X; alert()" })).toThrow();
  expect(() =>
    generate(app, { ...spec, fields: { name: { transform: "x => x" } } }),
  ).toThrow();
  expect(() => generate(app, { ...spec, fields: { typo: {} } })).toThrow(
    "Unknown field",
  );
  const blueprint = structuredClone(app);
  const op = blueprint.operations.find((op) => op.name === "create")!;
  delete op.onCreateIfExists;
  expect(() => generate(blueprint, spec)).toThrow("existing resource");
  op.steps.push(op.steps[0]!);
  expect(() => generate(blueprint, spec)).toThrow("single create");
});

it("checks without writing and leaves hand-written modules alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "generate-"));
  try {
    const file = join(
      dir,
      "packages/cloudflare/src/resources/flagship/flagship-app.resource.json",
    );
    const blueprint = join(dir, installed, "flagship/app.json");
    for (const [path, value] of [
      [file, spec],
      [blueprint, app],
    ] as const) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(value));
    }
    const { target } = await generateFile(dir, file, false);
    expect((await generateFile(dir, file, false)).changed).toBe(false);
    writeFileSync(blueprint, JSON.stringify({ ...app, version: "100.0.0" }));
    expect((await generateFile(dir, file, false)).versionOnly).toBe(true);
    writeFileSync(file, JSON.stringify({ ...spec, deletes: "other data" }));
    expect((await generateFile(dir, file, false)).versionOnly).toBe(false);
    const edited = readFileSync(target, "utf8") + "// manual edit\n";
    writeFileSync(target, edited);
    await expect(generateFile(dir, file, true)).rejects.toThrow("Out of date");
    expect(readFileSync(target, "utf8")).toBe(edited);
    writeFileSync(target, "export {};");
    await expect(generateFile(dir, file, false)).rejects.toThrow(
      "hand-written",
    );
    expect(readFileSync(target, "utf8")).toBe("export {};");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("uses the blueprint's clear request for an optional object sent as a whole", () => {
  const namespace = loadBlueprint(
    join(repo, installed, "ai-search/namespace.json"),
  );
  const { code } = generate(namespace, {
    blueprint: namespace.id,
    level: "untested",
    deletes: "example data",
    fields: {
      description: { default: null },
      public_endpoint_params: { default: null, external: true },
    },
  });
  expect(code).toContain(
    "public_endpoint_params: params.PublicEndpointParams ?? undefined",
  );
  expect(code).toContain(
    "public_endpoint_params: params.PublicEndpointParams ?? null",
  );
  expect(code).toContain("value: v.nullable(v.object(");
  expect(code).not.toContain("TODO");
});
