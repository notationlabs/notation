import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, test } from "vitest";
import { engines, using } from "./helpers/checks";
import { Project } from "./helpers/project";

const deploy = ["deploy", "--live", "--no-compile"];

test.each(engines)("1Password creation and shared item reads with %s", async (engine) => {
  await using project = await Project.create();
  const env = { OP_SAMPLE: "synthetic-credential" };
  const args = [...deploy, ...using(engine)];
  for (const app of ["stateless op-write", "stateless op-write", "op-read"]) {
    const result = await project.ok(args, { app, env });
    expect(JSON.stringify(result)).not.toContain(env.OP_SAMPLE);
  }
  const calls = await readFile(join(project.dir, "calls"), "utf8");
  expect(calls.match(/item create/g)).toHaveLength(1);
  expect(calls).not.toContain(env.OP_SAMPLE);
  const records = project.records();
  expect(records.map((r) => r.output.revision)).toEqual([
    "version:abc:1",
    "version:abc:1",
  ]);
  expect(JSON.stringify(records)).not.toContain(env.OP_SAMPLE);
});
