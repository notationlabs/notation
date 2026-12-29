import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, inject, test } from "vitest";
import { Project } from "./helpers/project";

const packages = join(import.meta.dirname, "../../packages");

describe("TypeScript app through the Blood engine", () => {
  test("a param function reading another deployed resource without a dependency sees its output", async () => {
    await using project = await Project.create();

    const modules = join(project.dir, "node_modules/@notation");
    for (const name of ["cli", "core", "reconciler", "resource", "utils"]) {
      await symlink(join(packages, name), join(modules, name));
    }
    const bin = join(project.dir, "node_modules/.bin");
    await mkdir(bin, { recursive: true });
    await symlink(inject("typescriptCli"), join(bin, "notation"));

    await writeFile(
      join(project.dir, "notation.config.ts"),
      `import { defineConfig, sqlite } from "@notation/core/config";
export default defineConfig({
  app: "ts-refs",
  entry: "infra.ts",
  state: sqlite(),
  defaultStage: "dev",
});
`,
    );

    await writeFile(
      join(project.dir, "infra.ts"),
      `import { kv } from "@notation/cloudflare/resources";

export const source = new kv.KVNamespace("source", {
  config: { AccountId: "fake-account", Title: "ts-refs-source" },
});
export const target = new kv.KVNamespace("target", {
  config: { AccountId: "fake-account", Title: "ts-refs-target" },
});
export const reader = new kv.KVJsonValue("reader", {
  config: { Key: "seen", Value: {} },
  dependencies: { namespace: target },
});
// Reads source's output inside a function contribution without depending on source.
reader.contribute(() => ({
  Value: { sourceId: (source.output as { NamespaceId?: string } | null)?.NamespaceId ?? "missing" },
}));
`,
    );

    const flags = [
      "--live",
      "--config",
      "notation.config.ts",
      "--concurrency",
      "1",
    ];
    await project.ok(["deploy", ...flags]);
    await project.ok(["deploy", ...flags]);

    const records = project.records();
    const sourceRecord = records.find((r) => r.id.endsWith(":source"))!;
    const readerRecord = records.find((r) => r.id.endsWith(":reader"))!;
    const expectedId = sourceRecord.output.NamespaceId;
    expect(typeof expectedId).toBe("string");
    expect(readerRecord.params.Value).toEqual({ sourceId: expectedId });
  });
});
