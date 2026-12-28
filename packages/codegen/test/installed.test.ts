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
  "cloudflare/artifacts/token":
    "GET /accounts/{account_id}/artifacts/namespaces/{namespace}/repos/{name}/tokens sends repo, which the request can't set",
  "cloudflare/d1/insights-settings": "The blueprint has no create operation",
  "cloudflare/dns/dnssec": "The blueprint has no create operation",
  "cloudflare/dns/zone-dns-settings": "The blueprint has no create operation",
  "cloudflare/email-sending/message": "The blueprint has no delete operation",
  "cloudflare/email-sending/sending-domain":
    "PATCH /zones/{zone_id}/email/sending/subdomains/{subdomain_id} sends preview_enabled, which the request can't set",
  "cloudflare/hyperdrive/mtls-certificate-binding":
    "POST /accounts/{account_id}/hyperdrive/mtls/bind sends enabled, which the request can't set",
  "cloudflare/queues/queue-consumer":
    "PUT /accounts/{account_id}/queues/{queue_id}/consumers/{consumer_id} sends type, which the update can't send, since the param is immutable. The blueprint doesn't record that PUT /accounts/{account_id}/queues/{queue_id}/consumers/{consumer_id} leaves type unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PUT /accounts/{account_id}/queues/{queue_id}/consumers/{consumer_id} would",
  "cloudflare/r2/catalog-maintenance": "The blueprint has no delete operation",
  "cloudflare/r2/job": "The blueprint has no delete operation",
  "cloudflare/r2/lifecycle":
    "PUT /accounts/{account_id}/r2/buckets/{bucket_name}/lifecycle sends rules, which the request can't set",
  "cloudflare/r2/local-uploads":
    "PUT /accounts/{account_id}/r2/buckets/{bucket_name}/local-uploads sends enabled, which the request can't set",
  "cloudflare/r2/managed-domain":
    "PUT /accounts/{account_id}/r2/buckets/{bucket_name}/domains/managed sends enabled, which the request can't set",
  "cloudflare/vectorize/vector":
    "POST /accounts/{account_id}/vectorize/v2/indexes/{index_name}/upsert sends body[].id, but [] means every entry of a list, and a request can only send an entry at a position, such as [0]",
  "cloudflare/workers-builds/build": "The blueprint has no delete operation",
  "cloudflare/workers-builds/preview-build-config":
    "The blueprint has no create operation",
  "cloudflare/workers-builds/repo-connection":
    "The blueprint has no read operation",
  "cloudflare/workers-routing/custom-domain":
    "PUT /accounts/{account_id}/workers/domains sends hostname, which the update can't send, since the param is immutable. The blueprint doesn't record that PUT /accounts/{account_id}/workers/domains leaves hostname unchanged when the request leaves it out, as createOnly or an ignoredOnUpdateBy that names PUT /accounts/{account_id}/workers/domains would",
  "cloudflare/workflows/settings": "The blueprint has no create operation",
  "cloudflare/workflows/version": "The blueprint has no create operation",
  "cloudflare/zones/hold":
    "DELETE /zones/{zone_id}/hold sends hold_after, which the request can't set",
  "cloudflare/zones/setting": "The blueprint has no create operation",
  "cloudflare/zones/zone":
    "PATCH /zones/{zone_id} sends paused, which the request can't set",
};

/**
 * The type errors of each draft that doesn't typecheck in its provider
 * package, by blueprint id, as `TS2322` and the start of the message.
 *
 * - `Cannot find module 'src/api/...'`: the provider package has no client for
 *   the service yet. Add the client before you use the draft.
 * - `Type '(key: ...'`: the read returns a value that the draft's schema
 *   doesn't allow, usually `null`.
 */
const typeErrors: Record<string, string[]> = {
  "cloudflare/artifacts/repository": ["TS2322 Type '(key: "],
  // `D1Database` names the output `DatabaseId`.
  "cloudflare/d1/database-tags": ["TS2339 Property 'Uuid' does not exist"],
  // The create returns `uuid`, which the client types as optional.
  "cloudflare/d1/database": ["TS2322 Type '(params: "],
  "cloudflare/email-sending/suppression": [
    "TS2307 Cannot find module 'src/api/email-sending'",
  ],
  "cloudflare/flagship/app": ["TS2307 Cannot find module 'src/api/flagship'"],
  "cloudflare/flagship/flag": ["TS2307 Cannot find module 'src/api/flagship'"],
  "cloudflare/hyperdrive/config": [
    "TS2307 Cannot find module 'src/api/hyperdrive'",
  ],
  "cloudflare/pipelines/pipeline": [
    "TS2307 Cannot find module 'src/api/pipelines'",
  ],
  "cloudflare/pipelines/sink": [
    "TS2307 Cannot find module 'src/api/pipelines'",
  ],
  "cloudflare/pipelines/stream": [
    "TS2307 Cannot find module 'src/api/pipelines'",
  ],
  "cloudflare/r2/event-notification": [
    "TS2339 Property 'ruleId' does not exist",
  ],
  "cloudflare/r2/sippy": [
    "TS2339 Property 'bucket' does not exist",
    "TS2339 Property 'region' does not exist",
    "TS2339 Property 'bucketUrl' does not exist",
    "TS2339 Property 'accessKeyId' does not exist",
    "TS2339 Property 'secretAccessKey' does not exist",
    "TS2339 Property 'accountName' does not exist",
    "TS2339 Property 'container' does not exist",
    "TS2339 Property 'accountKey' does not exist",
    "TS2339 Property 'sasToken' does not exist",
    "TS2339 Property 'clientEmail' does not exist",
    "TS2339 Property 'privateKey' does not exist",
    "TS2339 Property 'bucket' does not exist",
    "TS2339 Property 'region' does not exist",
    "TS2339 Property 'bucketUrl' does not exist",
    "TS2339 Property 'accessKeyId' does not exist",
    "TS2339 Property 'secretAccessKey' does not exist",
    "TS2339 Property 'accountName' does not exist",
    "TS2339 Property 'container' does not exist",
    "TS2339 Property 'accountKey' does not exist",
    "TS2339 Property 'sasToken' does not exist",
    "TS2339 Property 'clientEmail' does not exist",
    "TS2339 Property 'privateKey' does not exist",
  ],
  "cloudflare/tokens/account-token": ["TS2322 Type '(key: "],
  "cloudflare/tokens/user-token": ["TS2322 Type '(key: "],
  "cloudflare/vectorize/index": ["TS2322 Type '{ dimensions?: "],
  "cloudflare/vectorize/metadata-index": [
    "TS2339 Property 'result' does not exist on type 'ListMetadataIndexesOutput'.",
    "TS2339 Property 'result' does not exist on type 'ListMetadataIndexesOutput'.",
    "TS7006 Parameter 'entry' implicitly has an 'any' type.",
  ],
  "cloudflare/workers-builds/build-token": [
    "TS2307 Cannot find module 'src/api/workers-builds'",
  ],
  "cloudflare/workers-builds/deploy-hook": [
    "TS2307 Cannot find module 'src/api/workers-builds'",
  ],
  "cloudflare/workers-builds/environment-variables": [
    "TS2307 Cannot find module 'src/api/workers-builds'",
    "TS2322 Type '{ [x: string]: ",
    "TS2322 Type '{ [x: string]: ",
    "TS18048 'output' is possibly 'undefined'.",
  ],
  "cloudflare/workers-builds/trigger": [
    "TS2307 Cannot find module 'src/api/workers-builds'",
    "TS2322 Type '(key: ",
  ],
  "cloudflare/workers-builds/worker-build-config": [
    "TS2307 Cannot find module 'src/api/workers-builds'",
  ],
  "cloudflare/workflows/instance": [
    "TS2741 Property 'status' is missing in type '{ account_id: string; workflow_name: string; instance_id: string; }' but required in type 'ChangeInstanceStatusInput'.",
    "TS2322 Type '(key: ",
  ],
  "cloudflare/workflows/workflow": ["TS2322 Type '(key: "],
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
  it("are the 89 of the provider packages' Blueprints packages", () => {
    expect(files).toHaveLength(89);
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
