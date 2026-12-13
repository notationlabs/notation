import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "prettier";
import { describe, expect, it } from "vitest";
import { draftFile } from "../src/write.ts";

// Drafts every blueprint that the provider packages install, as the CLI
// drafts it, and pins what each drafts to or why it is refused. A draft is
// pinned by a snapshot of its module. That it drafts says nothing of whether
// the module typechecks or is correct: it is a start, which the TODOs say how
// to finish.

const repoDir = fileURLToPath(new URL("../../../", import.meta.url));
const packages = path.join(repoDir, "packages");

/**
 * Why each refused blueprint is refused. The draft is refused where the
 * blueprint lacks what the draft needs, and its message says what.
 */
const refused: Record<string, string> = {
  // Tags has no updatedBy or createOnly, so the draft can't tell whether
  // PutRule, which also updates the rule, keeps the tags that it leaves out.
  // A note says that it does, and that TagResource and UntagResource of the
  // event bus change them.
  "aws/eventbridge/rule":
    "PutRule sends Tags, which the update can't send, since the param is immutable. The blueprint doesn't record that PutRule leaves Tags unchanged when the request leaves it out, as createOnly or an updatedBy without PutRule would",
};

// The blueprints in the layouts of the AWS packages, a package for each
// service with its blueprints flat, and of the Cloudflare package, a directory
// for each service. Each file is found through the provider package's
// node_modules, so that a related blueprint of another service is found next
// to it, as the CLI finds it.
function installed(): string[] {
  const aws = path.join(packages, "aws/node_modules/@notation");
  const cloudflare = path.join(
    packages,
    "cloudflare/node_modules/@notation/blueprints-cloudflare",
  );
  const json = (dir: string) =>
    fs
      .readdirSync(dir)
      .filter((file) => file.endsWith(".json") && file !== "package.json")
      .map((file) => path.join(dir, file));

  return [
    ...fs
      .readdirSync(aws)
      .filter((name) => name.startsWith("blueprints-aws-"))
      .flatMap((name) => json(path.join(aws, name))),
    ...fs
      .readdirSync(cloudflare, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name !== "dist")
      .flatMap((entry) => json(path.join(cloudflare, entry.name))),
  ];
}

const files = installed();
const idOf = (file: string): string =>
  JSON.parse(fs.readFileSync(file, "utf8")).id;

describe("the installed blueprints", () => {
  it("are the 28 of the provider packages' Blueprints packages", () => {
    expect(files).toHaveLength(28);
  });

  it("include each refused blueprint", () => {
    const ids = files.map(idOf);
    for (const id of Object.keys(refused)) expect(ids).toContain(id);
  });
});

describe.each(files.map((file) => ({ id: idOf(file), file })))(
  "the installed blueprint $id",
  ({ id, file }) => {
    const reason = refused[id];

    if (reason) {
      it("is refused, with the reason", () => {
        expect(() => draftFile(file, repoDir)).toThrow(reason);
      });
      return;
    }

    it("drafts its resource module", async () => {
      const { draft } = draftFile(file, repoDir);
      const code = await format(draft.code, { parser: "typescript" });
      await expect(code).toMatchFileSnapshot(
        `__snapshots__/installed/${draft.packageName}/${draft.path.replace(/^src\/resources\//, "")}.snap`,
      );
    });
  },
);
