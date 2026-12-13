import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "prettier";
import { describe, expect, it } from "vitest";
import { draftFile } from "../src/write.ts";

// Drafts every blueprint that the provider packages install, as the CLI
// drafts it, and pins what each drafts to or why it is refused. A draft is
// pinned by a snapshot of its module, the sends that its requests leave out,
// and the errors of a typecheck of it in its provider package. A draft that
// typechecks can still be wrong: it is a start, which the TODOs say how to
// finish.

const repoDir = fileURLToPath(new URL("../../../", import.meta.url));
const packages = path.join(repoDir, "packages");

/**
 * Why each refused blueprint is refused. The draft is refused where the
 * blueprint lacks what the draft needs, and its message says what.
 */
const refused: Record<string, string> = {
  // PutRule also updates the rule, and sends Tags, which the draft can't
  // send in an update. In aws/eventbridge/rule 0.3.0, Tags isn't createOnly
  // and has no ignoredOnUpdateBy, so the blueprint doesn't record that PutRule
  // keeps the tags that a request leaves out, and PutRule's onOmittedFields is
  // "removed".
  "aws/eventbridge/rule":
    "PutRule sends Tags, which the update can't send, since the param is immutable. The blueprint doesn't record that PutRule leaves Tags unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PutRule would",
};

/**
 * The type errors of each draft that doesn't typecheck in its provider
 * package, by blueprint id, as `TS2322` and the start of the message. Every
 * installed draft typechecks.
 */
const typeErrors: Record<string, string[]> = {};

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

const drafted = files
  .map((file) => ({ id: idOf(file), file }))
  .filter(({ id }) => !refused[id])
  .map(({ id, file }) => ({ id, ...draftFile(file, repoDir) }));

describe("the installed drafts", () => {
  it("name each send that their requests leave out", async () => {
    const lines = drafted.flatMap(({ id, draft }) =>
      draft.omitted.map(
        (entry) =>
          `${id} ${entry.operation}: ${entry.call} leaves out ${entry.path}, ${entry.reason}`,
      ),
    );
    await expect(`${lines.join("\n")}\n`).toMatchFileSnapshot(
      "__snapshots__/installed/omitted.txt.snap",
    );
  });

  // Each package's drafts are written to a directory in its node_modules,
  // which resolves the package's imports as its own modules do, and checked
  // with the package's compiler options. The package's dependencies must be
  // built, as `pok build` builds them.
  it.each(["aws", "cloudflare"])(
    "typecheck in the %s package, but for the pinned errors",
    (packageName) => {
      const packageDir = path.join(packages, packageName);
      // A fresh install has no node_modules/.cache.
      const cache = path.join(packageDir, "node_modules/.cache");
      fs.mkdirSync(cache, { recursive: true });
      const dir = fs.mkdtempSync(path.join(cache, "codegen-drafts-"));
      try {
        const ofPackage = drafted.filter(
          ({ draft }) => draft.packageName === packageName,
        );
        const fileOf = new Map<string, string>();
        for (const { id, draft } of ofPackage) {
          const file = `${id.replaceAll("/", "__")}.ts`;
          fs.writeFileSync(path.join(dir, file), draft.code);
          fileOf.set(file, id);
        }
        fs.writeFileSync(
          path.join(dir, "tsconfig.json"),
          JSON.stringify({
            extends: path.relative(dir, path.join(packageDir, "tsconfig.json")),
            compilerOptions: { types: ["node"] },
            files: [...fileOf.keys()],
          }),
        );

        const errors: Record<string, string[]> = {};
        for (const line of typecheck(dir)) {
          const match =
            /^(?:.*\/)?([^/(]+)\(\d+,\d+\): error (TS\d+): (.*)$/.exec(line);
          const id = match && fileOf.get(match[1]!);
          if (!id) {
            throw new Error(`The typecheck failed outside the drafts: ${line}`);
          }
          (errors[id] ??= []).push(`${match[2]} ${match[3]}`);
        }

        for (const { id } of ofPackage) {
          const expected = (typeErrors[id] ?? []).map((error) =>
            expect.stringContaining(error),
          );
          expect(errors[id] ?? [], id).toEqual(expected);
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

/** The error lines of a typecheck of the project in `dir`. */
function typecheck(dir: string): string[] {
  const tsc = path.join(repoDir, "node_modules/.bin/tsc");
  try {
    execFileSync(tsc, ["--noEmit", "--pretty", "false", "-p", dir], {
      cwd: repoDir,
      encoding: "utf8",
    });
    return [];
  } catch (error) {
    const output = String((error as { stdout?: string }).stdout ?? "");
    return output.split("\n").filter((line) => line.includes(": error TS"));
  }
}
