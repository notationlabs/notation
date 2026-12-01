import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "prettier";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadBlueprint, type Blueprint } from "../src/blueprint.ts";
import { draft, type DraftOptions } from "../src/draft.ts";
import { writeDraft } from "../src/write.ts";

const fixtures = fileURLToPath(
  new URL("fixtures/blueprints/", import.meta.url),
);
const bucket = loadBlueprint(`${fixtures}cloudflare/r2/bucket.json`);
const customDomain = loadBlueprint(
  `${fixtures}cloudflare/r2/custom-domain.json`,
);
const templates = { operation: "// operation\n", operationTest: "// test\n" };

function options(files: Record<string, string> = {}): DraftOptions {
  return {
    related: new Map([[bucket.id, bucket]]),
    existing: (file) => files[file],
    templates,
  };
}

const formatted = (code: string) => format(code, { parser: "typescript" });

describe("draft of the R2 custom domain blueprint", () => {
  const withBucket = { "src/resources/r2/r2-bucket.ts": "" };

  it("writes the resource and api modules, and the modules they import", async () => {
    const { packageName, files } = draft(customDomain, options(withBucket));

    expect(packageName).toBe("cloudflare");
    expect([...files.keys()]).toEqual([
      "src/api/r2/shared.ts",
      "src/api/operation.ts",
      "test/api/operation.test.ts",
      "src/api/r2/custom-domain.ts",
      "src/resources/r2/r2-custom-domain.ts",
    ]);

    for (const [file, snapshot] of [
      ["src/resources/r2/r2-custom-domain.ts", "r2-custom-domain.ts.snap"],
      ["src/api/r2/custom-domain.ts", "custom-domain.ts.snap"],
      ["src/api/r2/shared.ts", "shared.ts.snap"],
    ]) {
      await expect(await formatted(files.get(file!)!)).toMatchFileSnapshot(
        `__snapshots__/${snapshot}`,
      );
    }
  });

  it("takes the bucket's keys from a bucket dependency, and blocks the bucket's delete", () => {
    const resource = draft(customDomain, options(withBucket)).files.get(
      "src/resources/r2/r2-custom-domain.ts",
    )!;

    expect(resource).toContain("bucket: R2BucketInstance;");
    expect(resource).toContain("BucketName: deps.bucket.output.BucketName,");
    expect(resource).toContain("AccountId: deps.bucket.output.AccountId,");
    expect(resource).toContain("blocksDeleteOf: [R2Bucket.type],");
    expect(resource).toContain(
      "TODO: depend on cloudflare/zones/zone, which has no resource in the package",
    );
  });

  it("takes the account from the runtime when the package has no bucket resource", () => {
    const resource = draft(customDomain, options()).files.get(
      "src/resources/r2/r2-custom-domain.ts",
    )!;

    expect(resource).not.toContain("requireDependencies");
    expect(resource).toContain(
      "deriveParams: () => ({ AccountId: accountId() }),",
    );
  });

  it("writes only the shared parts that the package's shared module lacks", () => {
    const files = draft(
      customDomain,
      options({
        ...withBucket,
        "src/api/r2/shared.ts":
          "export const bucketPath = (accountId: string, bucketName: string) => ``;\n",
        "src/api/operation.ts": "",
        "test/api/operation.test.ts": "",
      }),
    ).files;
    const api = files.get("src/api/r2/custom-domain.ts")!;

    expect([...files.keys()]).toEqual([
      "src/api/r2/custom-domain.ts",
      "src/resources/r2/r2-custom-domain.ts",
    ]);
    expect(api).toContain(
      "shared.bucketPath(input.account_id, input.bucket_name)",
    );
    expect(api).toContain('"cf-r2-jurisdiction": input.jurisdiction');
    expect(api).toContain('tag: "10006 not found"');
  });
});

describe("a package with a service module file", () => {
  it("refuses to draft into a folder with the same module name", () => {
    expect(() => draft(customDomain, options({ "src/api/r2.ts": "" }))).toThrow(
      "The package has src/api/r2.ts, and the draft writes its api modules into the folder src/api/r2/. Move src/api/r2.ts to src/api/r2/index.ts first.",
    );
  });
});

describe("draft of the R2 bucket blueprint", () => {
  const files = draft(bucket, options()).files;
  const api = files.get("src/api/r2/bucket.ts")!;
  const resource = files.get("src/resources/r2/r2-bucket.ts")!;

  it("waits out the blueprint's reuse delay when a create is refused for a name in use", () => {
    expect(api).toMatch(
      /tag: "10073 retry".*action: \{ retryAfterSeconds: 60 \}/,
    );
  });

  it("names the name field after the resource, and makes it the primary key", () => {
    expect(resource).toMatch(/BucketName: \{[^}]*primaryKey: true/);
  });

  it("leaves out the fields that the create call doesn't send, with a TODO", () => {
    expect(resource).toContain("TODO: cors is not a param");
    expect(resource).not.toMatch(/^\s+Cors: \{/m);
  });
});

describe("a retry error without a reuse delay", () => {
  it("waits 10 seconds, with a TODO", () => {
    const blueprint: Blueprint = structuredClone(bucket);
    delete blueprint.identity.reuseDelay;
    const api = draft(blueprint, options()).files.get("src/api/r2/bucket.ts")!;

    expect(api).toContain("TODO: the blueprint doesn't say how long to wait.");
    expect(api).toMatch(/tag: "10073 retry".*retryAfterSeconds: 10 /);
  });
});

describe("writeDraft", () => {
  let repo: string;

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "codegen-"));
    fs.mkdirSync(path.join(repo, "packages/cloudflare/src/resources/r2"), {
      recursive: true,
    });
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it("writes the files that don't exist, and never overwrites a file", () => {
    const resource = path.join(
      repo,
      "packages/cloudflare/src/resources/r2/r2-custom-domain.ts",
    );
    fs.writeFileSync(resource, "// owned by hand\n");

    const { written, skipped } = writeDraft(
      `${fixtures}cloudflare/r2/custom-domain.json`,
      repo,
    );

    expect(skipped).toEqual([
      "packages/cloudflare/src/resources/r2/r2-custom-domain.ts",
    ]);
    expect(written).toEqual([
      "packages/cloudflare/src/api/r2/shared.ts",
      "packages/cloudflare/src/api/operation.ts",
      "packages/cloudflare/test/api/operation.test.ts",
      "packages/cloudflare/src/api/r2/custom-domain.ts",
    ]);
    expect(fs.readFileSync(resource, "utf8")).toBe("// owned by hand\n");
  });

  it("refuses a blueprint file that isn't at its id's path", () => {
    const moved = path.join(repo, "custom-domain.json");
    fs.copyFileSync(`${fixtures}cloudflare/r2/custom-domain.json`, moved);

    expect(() => writeDraft(moved, repo)).toThrow(
      /is not at a path that ends in cloudflare\/r2\/custom-domain.json/,
    );
  });
});
