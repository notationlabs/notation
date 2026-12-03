import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "prettier";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadBlueprint, type Blueprint } from "../src/blueprint.ts";
import { draft, type DraftOptions } from "../src/draft.ts";
import { loadDialect, writeDraft } from "../src/write.ts";
import { aws, cloudflare } from "./fixtures/dialects.ts";

const fixtures = fileURLToPath(
  new URL("fixtures/blueprints/", import.meta.url),
);
const bucket = loadBlueprint(`${fixtures}cloudflare/r2/bucket.json`);
const customDomain = loadBlueprint(
  `${fixtures}cloudflare/r2/custom-domain.json`,
);
const logGroup = loadBlueprint(`${fixtures}aws/logs/log-group.json`);

// A package with the runtime module, and the files given.
function options(
  files: Record<string, string> = {},
  dialect = cloudflare,
): DraftOptions {
  const all: Record<string, string> = { "src/api/operation.ts": "", ...files };
  return {
    dialect,
    related: new Map([[bucket.id, bucket]]),
    existing: (file) => all[file],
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
      "src/api/r2/custom-domain.ts",
      "src/resources/r2/r2-custom-domain.ts",
    ]);

    for (const [file, snapshot] of [
      ["src/resources/r2/r2-custom-domain.ts", "r2-custom-domain.ts.snap"],
      ["src/api/r2/custom-domain.ts", "custom-domain.ts.snap"],
      ["src/api/r2/shared.ts", "shared.ts.snap"],
    ]) {
      await expect(await formatted(files.get(file!)!)).toMatchFileSnapshot(
        `__snapshots__/cloudflare/${snapshot}`,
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

describe("a call with a query", () => {
  it("imports query from @notation/resource, and Operation as a type", () => {
    const blueprint: Blueprint = structuredClone(customDomain);
    const read = blueprint.calls.find(
      (call) =>
        call.name ===
        "GET /accounts/{account_id}/r2/buckets/{bucket_name}/domains/custom/{domain}",
    )!;
    read.sends.push({ path: "domain", field: "domain", in: "query" });
    const api = draft(blueprint, options()).files.get(
      "src/api/r2/custom-domain.ts",
    )!;

    expect(api.split("\n").slice(0, 3)).toEqual([
      'import { query } from "@notation/resource";',
      'import type { Operation } from "src/api/operation";',
      'import * as shared from "./shared";',
    ]);
    expect(api).toContain('${query({ "domain": input.domain })}`');
  });
});

describe("a shared error with a code that isn't a number", () => {
  it("refuses to draft for Cloudflare", () => {
    const blueprint: Blueprint = structuredClone(customDomain);
    blueprint.errors.find((error) => !error.calls)!.code = "BucketNotFound";

    expect(() => draft(blueprint, options())).toThrow(
      "The error code BucketNotFound is not a number, and the package's ErrorMatcher takes a number as its code",
    );
  });
});

describe("a read that returns a member outside the member that send returns", () => {
  it("refuses to draft", () => {
    const blueprint: Blueprint = structuredClone(customDomain);
    const read = blueprint.operations.find(
      (operation) => operation.name === "read",
    )!;
    const call = blueprint.calls.find(
      (call) => call.name === read.steps[0]!.call,
    )!;
    call.returns.find((entry) => "field" in entry)!.path = "errors";

    expect(() => draft(blueprint, options())).toThrow(
      `${call.name} returns errors, which is outside result, the member of the response that send returns`,
    );
  });
});

describe("a blueprint without calls", () => {
  it("refuses to draft", () => {
    const blueprint: Blueprint = { ...structuredClone(logGroup), calls: [] };

    expect(() => draft(blueprint, options({}, aws))).toThrow(
      "The blueprint aws/logs/log-group has no calls",
    );
  });
});

describe("a blueprint that the encoding can't draft", () => {
  it("fails with the encoding's reason before anything else", () => {
    const blueprint: Blueprint = {
      ...structuredClone(logGroup),
      service: "Simple Queue Service",
      operations: [],
    };

    expect(() =>
      draft(blueprint, { ...options({}, aws), existing: () => undefined }),
    ).toThrow(
      "The package's dialect has no SDK package for Simple Queue Service. Add it to services in src/api/dialect.ts",
    );
  });
});

describe("a package without the runtime module", () => {
  it("refuses to draft, since the draft imports send and sendCreate from it", () => {
    expect(() =>
      draft(customDomain, {
        dialect: cloudflare,
        related: new Map(),
        existing: () => undefined,
      }),
    ).toThrow(
      "The package has no src/api/operation.ts, which the draft imports send and sendCreate from",
    );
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

  it("makes the update's first step that changes a param, and lists the other steps as TODOs", () => {
    expect(resource).toContain(
      "TODO: make PATCH /accounts/{account_id}/r2/buckets/{bucket_name} only",
    );
    expect(resource).toMatch(
      /TODO: after PATCH \/accounts\/\{account_id\}\/r2\/buckets\/\{bucket_name\}, make\s+\/\/\s+PUT \/accounts\/\{account_id\}\/r2\/buckets\/\{bucket_name\}\/cors when CORS/,
    );
  });
});

describe("draft of the CloudWatch Logs log group blueprint", () => {
  const files = draft(logGroup, options({}, aws)).files;
  const api = files.get("src/api/logs/log-group.ts")!;
  const resource = files.get(
    "src/resources/logs/cloud-watch-logs-log-group.ts",
  )!;

  it("writes the resource and api modules", async () => {
    expect([...files.keys()]).toEqual([
      "src/api/logs/shared.ts",
      "src/api/logs/log-group.ts",
      "src/resources/logs/cloud-watch-logs-log-group.ts",
    ]);

    for (const [file, snapshot] of [
      [
        "src/resources/logs/cloud-watch-logs-log-group.ts",
        "cloud-watch-logs-log-group.ts.snap",
      ],
      ["src/api/logs/log-group.ts", "log-group.ts.snap"],
      ["src/api/logs/shared.ts", "shared.ts.snap"],
    ]) {
      await expect(await formatted(files.get(file!)!)).toMatchFileSnapshot(
        `__snapshots__/aws/${snapshot}`,
      );
    }
  });

  it("makes each call with the SDK command of the service's client", () => {
    expect(api).toContain(
      'import * as sdk from "@aws-sdk/client-cloudwatch-logs";',
    );
    expect(api).toContain(
      'import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";',
    );
    expect(api).toContain("command: sdk.CreateLogGroupCommand,");
    expect(api).toContain(
      "input: (input: DeleteLogGroupInput) => ({ logGroupName: input.logGroupName, }),",
    );
  });

  it("matches an error by its exception name, and by its message when another error has the name", () => {
    expect(api).toContain(
      'matchers: [{"code":"ResourceAlreadyExistsException","status":400}]',
    );
    expect(api).toContain(
      'matchers: [{"code":"InvalidParameterException","status":400,"message":"LogGroup has delete protection enabled.',
    );
  });

  it("finds the log group's entry in the list that the read returns, by its key", () => {
    expect(resource).toContain(
      "const entry = output?.logGroups?.find((entry) => entry.logGroupName === key.LogGroupName);",
    );
    expect(resource).toContain(
      "const readParams = (output: api.GetLogGroupEntry)",
    );
  });

  it("names the log group in the read's list of identifiers, so the first page holds it", () => {
    expect(api).toContain(
      "input: (input: GetLogGroupInput) => ({ logGroupIdentifiers: [input.logGroupName], }),",
    );
    expect(api).toMatch(
      /export type GetLogGroupInput = \{[^}]*logGroupName: string;/,
    );
    expect(resource).not.toContain("TODO: DescribeLogGroups sends no field");
    expect(resource).not.toContain(
      "TODO: DescribeLogGroups returns its result in pages",
    );
  });

  it("reads only the first page when the read doesn't name the resource", () => {
    const blueprint: Blueprint = structuredClone(logGroup);
    const read = blueprint.calls.find(
      (call) => call.name === "DescribeLogGroups",
    )!;
    read.sends = read.sends.filter((entry) => !("field" in entry));
    const resource = draft(blueprint, options({}, aws)).files.get(
      "src/resources/logs/cloud-watch-logs-log-group.ts",
    )!;

    expect(resource).toContain(
      "TODO: DescribeLogGroups sends no field of the key",
    );
    expect(resource).toContain(
      "TODO: DescribeLogGroups returns its result in pages",
    );
  });

  it("types the result without nulls, since the SDK leaves out a member without a value", () => {
    expect(api).toContain("logGroups?: GetLogGroupEntry[];");
    expect(api).not.toContain("| null");
    expect(resource).not.toContain("withoutNulls");
    expect(resource).toContain("Arn: output.arn,");
  });

  it("makes the step without a condition, after the steps with one", () => {
    expect(api).toContain("command: sdk.DeleteLogGroupCommand,");
    expect(resource).toMatch(
      /TODO: before DeleteLogGroup, make PutLogGroupDeletionProtection when/,
    );
  });

  it("makes the update's first step that changes a param", () => {
    expect(api).toContain("command: sdk.AssociateKmsKeyCommand,");
    expect(resource).toContain(
      "TODO: make AssociateKmsKey only when kmsKeyId is set or changed.",
    );
  });

  it("names the provider in the TODOs", () => {
    expect(resource).toMatch(/TODO: AWS refuses in CreateLogGroup with\s/);
    expect(resource).not.toContain("Cloudflare");
  });
});

describe("the default error actions", () => {
  it("fails an already-exists error on create, with a TODO", () => {
    const api = draft(logGroup, options({}, aws)).files.get(
      "src/api/logs/log-group.ts",
    )!;

    expect(api).toMatch(
      /TODO: fail, or use "alreadyExists".*\n.*tag: "ResourceAlreadyExistsException already exists"/,
    );
  });

  it("fails a server error, since the runtime throws it without its action", () => {
    const blueprint: Blueprint = structuredClone(logGroup);
    blueprint.errors.find(
      (error) => error.code === "ServiceUnavailableException",
    )!.status = 503;
    const api = draft(blueprint, options({}, aws)).files.get(
      "src/api/logs/log-group.ts",
    )!;

    expect(api).toContain(
      '{ ...shared.retryServiceUnavailableException, action: "fail", },',
    );
  });

  it("matches an error without a code or message by its status", () => {
    const blueprint: Blueprint = structuredClone(customDomain);
    blueprint.errors.push({
      kind: "retry",
      status: 429,
    } as Blueprint["errors"][number]);
    const shared = draft(blueprint, options()).files.get(
      "src/api/r2/shared.ts",
    )!;

    expect(shared).toContain('matchers: [{"status":429}]');
  });
});

describe("an update whose steps don't change a param", () => {
  it("is left out, with a TODO", () => {
    const blueprint: Blueprint = structuredClone(logGroup);
    const update = blueprint.operations.find(
      (operation) => operation.name === "update",
    )!;
    update.steps = [
      { call: "DisassociateKmsKey", when: "kmsKeyId is removed" },
    ];
    const resource = draft(blueprint, options({}, aws)).files.get(
      "src/resources/logs/cloud-watch-logs-log-group.ts",
    )!;

    expect(resource).toContain("TODO: write the update.");
    expect(resource).not.toContain("update: async");
    expect(resource).toContain(
      'KmsKeyId: {\n    propertyType: "param",\n    presence: "optional",\n    immutable: true,',
    );
  });
});

describe("writeDraft", () => {
  let repo: string;

  beforeEach(() => {
    repo = fs.mkdtempSync(path.join(os.tmpdir(), "codegen-"));
    fs.mkdirSync(path.join(repo, "packages/cloudflare/src/resources/r2"), {
      recursive: true,
    });
    fs.mkdirSync(path.join(repo, "packages/cloudflare/src/api"));
    fs.writeFileSync(
      path.join(repo, "packages/cloudflare/src/api/operation.ts"),
      "",
    );
    fs.writeFileSync(
      path.join(repo, "packages/cloudflare/src/api/dialect.ts"),
      `export const dialect = ${JSON.stringify(cloudflare)};`,
    );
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

describe("loadDialect", () => {
  const packages = fileURLToPath(new URL("../../", import.meta.url));

  it("reads the facts of each provider package, which the test fixtures copy", () => {
    expect(loadDialect(path.join(packages, "cloudflare"))).toEqual(cloudflare);
    expect(loadDialect(path.join(packages, "aws"))).toEqual(aws);
  });

  it("refuses a package without src/api/dialect.ts", () => {
    expect(() => loadDialect(path.join(packages, "codegen"))).toThrow(
      /has no src\/api\/dialect.ts, which tells the generator how to draft into the package/,
    );
  });
});
