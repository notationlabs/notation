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
const packages = fileURLToPath(new URL("../../", import.meta.url));
const bucket = loadBlueprint(`${fixtures}cloudflare/r2/bucket.json`);
const customDomain = loadBlueprint(
  `${fixtures}cloudflare/r2/custom-domain.json`,
);
const logGroup = loadBlueprint(`${fixtures}aws/cloudwatch-logs/log-group.json`);

// The modules of the provider packages that every draft reads: the error
// mappers, and the modules that export the services' clients, as the
// packages have them.
const packageFiles: Record<string, string> = {
  "src/api/errors.ts": "",
  "src/api/r2.ts": fs.readFileSync(
    path.join(packages, "cloudflare/src/api/r2.ts"),
    "utf8",
  ),
  "src/resources/utils/errors.ts": "",
  "src/resources/utils/aws-clients.ts": fs.readFileSync(
    path.join(packages, "aws/src/resources/utils/aws-clients.ts"),
    "utf8",
  ),
};

// Options for a package that has `packageFiles` and the given files.
function options(files: Record<string, string | undefined> = {}): DraftOptions {
  const all = { ...packageFiles, ...files };
  return {
    related: new Map([[bucket.id, bucket]]),
    existing: (file) => all[file],
  };
}

const formatted = (code: string) => format(code, { parser: "typescript" });

describe("draft of the R2 custom domain blueprint", () => {
  const withBucket = { "src/resources/r2/r2-bucket.ts": "" };
  const resource = draft(customDomain, options(withBucket)).code;

  it("writes the resource module", async () => {
    const { packageName, path } = draft(customDomain, options(withBucket));

    expect(packageName).toBe("cloudflare");
    expect(path).toBe("src/resources/r2/r2-custom-domain.ts");
    await expect(await formatted(resource)).toMatchFileSnapshot(
      "__snapshots__/cloudflare/r2-custom-domain.ts.snap",
    );
  });

  it("makes each call with the method of the package's client of the service", () => {
    expect(resource).toContain('import { r2 } from "src/api/r2";');
    expect(resource).toContain(
      "await r2.createCustomDomain(createRequest(params));",
    );
  });

  it("throws the errors that the create doesn't handle with mapToStandardCreateError", () => {
    expect(resource).toContain(
      'import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";',
    );
    expect(resource).toMatch(
      /createCustomDomain\(createRequest\(params\)\);\n\s+\} catch \(error\) \{\n\s+mapToStandardCreateError\(error\);/,
    );
  });

  it("builds each request in the shape of the method's input", () => {
    expect(resource).toContain('"cf-r2-jurisdiction": params.Jurisdiction,');
    expect(resource).toContain("): CreateCustomDomainInput => ({");
    expect(resource).toMatch(
      /import type \{[^}]*CreateCustomDomainInput[^}]*\} from "@notation\/blueprints-cloudflare\/r2";/,
    );
  });

  it("reads a domain that the read doesn't find as not found", () => {
    expect(resource).toContain(
      'import { matchError } from "@notation/blueprints-cloudflare";',
    );
    expect(resource).toContain(
      "const known = matchError(error, r2.getCustomDomain);",
    );
    expect(resource).toContain(
      'if (known?.kind !== "not found") mapToStandardError(error, { known });',
    );
  });

  it("reads the result that the method returns, without Cloudflare's envelope", () => {
    expect(resource).toContain(
      "const readParams = (output: GetCustomDomainOutput) => ({",
    );
    expect(resource).toContain("ZoneName: output.zoneName,");
  });

  it("names the type of a field's values, and checks the field against the blueprint's values", () => {
    expect(resource).toMatch(
      /import \{\s*values,[^}]*type CustomDomainMinTLS[^}]*\} from "@notation\/blueprints-cloudflare\/r2\/custom-domain";/,
    );
    expect(resource).toContain("MinTLS?: CustomDomainMinTLS;");
    expect(resource).toContain("v.picklist(values.minTLS)");
    expect(resource).toContain('v.picklist(values["status.ssl"])');
    expect(resource).not.toContain("everyValue");
  });

  it("takes the bucket's keys from a bucket dependency, and blocks the bucket's delete", () => {
    expect(resource).toContain("bucket: R2BucketInstance;");
    expect(resource).toContain("BucketName: deps.bucket.output.BucketName,");
    expect(resource).toContain("AccountId: deps.bucket.output.AccountId,");
    expect(resource).toContain("blocksDeleteOf: [R2Bucket.type],");
    expect(resource).toContain(
      "TODO: depend on cloudflare/zones/zone, which has no resource in the package",
    );
  });

  it("leaves a key field that no dependency gives to config, with a TODO to derive it", () => {
    const resource = draft(customDomain, options()).code;

    expect(resource).not.toContain("deriveParams");
    expect(resource).toContain(
      "// TODO: derive AccountId, or leave it a param that the user sets.",
    );
    expect(resource).not.toContain("TODO: derive Domain");
  });

  it("derives no TODO for a key field that a dependency gives", () => {
    expect(resource).not.toContain("TODO: derive AccountId");
  });
});

describe("draft of the R2 bucket blueprint", () => {
  const resource = draft(bucket, options()).code;

  it("says that deploy takes over a bucket that exists", () => {
    expect(resource).toMatch(
      /TODO: mapToStandardCreateError throws ResourceAlreadyExistsError after an\s+\/\/\s+"already exists" error, and deploy takes the existing resource over\./,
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
    expect(resource).toContain(
      "await r2.updateBucket(updateRequest(key, params));",
    );
  });
});

describe("draft of the CloudWatch Logs log group blueprint", () => {
  const { path: modulePath, code: resource } = draft(logGroup, options());

  it("writes the resource module", async () => {
    expect(modulePath).toBe(
      "src/resources/cloudwatch-logs/cloud-watch-logs-log-group.ts",
    );
    await expect(await formatted(resource)).toMatchFileSnapshot(
      "__snapshots__/aws/cloud-watch-logs-log-group.ts.snap",
    );
  });

  it("doesn't repeat the resource's name in the name of a value type", () => {
    expect(resource).toContain("LogGroupClass?: LogGroupClass;");
  });

  it("says to make the calls after the create's call in a try that throws mapToCreatedError", () => {
    expect(resource).toMatch(
      /TODO: make the calls after CreateLogGroup in a try whose catch throws\s+\/\/\s+mapToCreatedError\(error\)\./,
    );
  });

  it("makes each call with the method of the package's client of the service", () => {
    expect(resource).toContain(
      'import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";',
    );
    expect(resource).toContain(
      "await cloudWatchLogsClient().createLogGroup(createRequest(params));",
    );
    expect(resource).toContain("): CreateLogGroupInput => ({");
    expect(resource).not.toContain("@aws-sdk");
    expect(resource).not.toContain("sdk.");
  });

  it("imports matchError and the methods' types from the service's package, and the values from the blueprint's module", () => {
    expect(resource).toMatch(
      /import \{\s*matchError,[^}]*type CreateLogGroupInput,[^}]*\} from "@notation\/blueprints-aws-cloudwatch-logs";/,
    );
    expect(resource).toMatch(
      /import \{\s*values,[^}]*\} from "@notation\/blueprints-aws-cloudwatch-logs\/log-group";/,
    );
    expect(resource).toContain(
      'import { mapToStandardCreateError, mapToStandardError } from "src/resources/utils/errors";',
    );
  });

  it("finds the log group's entry in the list that the read returns, by its key", () => {
    expect(resource).toContain(
      "const entry = output?.logGroups?.find((entry) => entry.logGroupName === key.LogGroupName);",
    );
    expect(resource).toContain(
      'const readParams = (output: NonNullable<DescribeLogGroupsOutput["logGroups"]>[number])',
    );
  });

  it("leaves out of the read's request a filter that the key doesn't give", () => {
    expect(resource).toMatch(
      /const readRequest = \(key: CloudWatchLogsLogGroupKey\) => \(\{ logGroupIdentifiers: \[key\.LogGroupName\], \}\);/,
    );
  });

  it("names the log group in the read's list of identifiers, so the first page holds it", () => {
    expect(resource).toContain("logGroupIdentifiers: [key.LogGroupName],");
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
    const resource = draft(blueprint, options()).code;

    expect(resource).toContain(
      "TODO: DescribeLogGroups sends no field of the key",
    );
    expect(resource).toContain(
      "TODO: DescribeLogGroups returns its result in pages",
    );
  });

  it("deletes a log group that is gone without an error", () => {
    expect(resource).toContain(
      "const known = matchError(error, cloudWatchLogsClient().deleteLogGroup);",
    );
    expect(resource).toContain('if (known?.kind === "not found") return;');
  });

  it("makes the step without a condition, after the steps with one", () => {
    expect(resource).toContain("await cloudWatchLogsClient().deleteLogGroup(");
    expect(resource).toMatch(
      /TODO: before DeleteLogGroup, make PutLogGroupDeletionProtection when/,
    );
  });

  it("makes the update's first step that changes a param", () => {
    expect(resource).toContain("await cloudWatchLogsClient().associateKmsKey(");
    expect(resource).toContain(
      "TODO: make AssociateKmsKey only when kmsKeyId is set or changed.",
    );
  });

  it("names the provider in the TODOs", () => {
    expect(resource).toMatch(/TODO: AWS refuses in CreateLogGroup with\s/);
    expect(resource).not.toContain("Cloudflare");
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
    const resource = draft(blueprint, options()).code;

    expect(resource).toContain("TODO: write the update.");
    expect(resource).not.toContain("update: async");
    expect(resource).toContain(
      'KmsKeyId: {\n    propertyType: "param",\n    presence: "optional",\n    immutable: true,',
    );
  });
});

describe("a blueprint without calls", () => {
  it("refuses to draft", () => {
    const blueprint: Blueprint = { ...structuredClone(logGroup), calls: [] };

    expect(() => draft(blueprint, options())).toThrow(
      "The blueprint aws/cloudwatch-logs/log-group has no calls",
    );
  });
});

describe("a blueprint of another provider than AWS with a call without a function", () => {
  const withoutFunction = (name: string) => {
    const blueprint: Blueprint = structuredClone(customDomain);
    delete blueprint.calls.find((call) => call.function === name)!.function;
    return blueprint;
  };

  it("refuses to draft when the draft makes the call", () => {
    const blueprint = withoutFunction("createCustomDomain");

    expect(() => draft(blueprint, options())).toThrow(
      `The call ${blueprint.calls[0]!.name} has no function in the blueprint, so the client of R2 has no method for it`,
    );
  });

  it("drafts when the draft doesn't make the call", () => {
    const { code } = draft(withoutFunction("listCustomDomains"), options());

    expect(code).toContain("await r2.getCustomDomain(keyRequest(key));");
  });
});

describe("a package without a client of the service", () => {
  it("refuses to draft", () => {
    expect(() =>
      draft(
        logGroup,
        options({ "src/resources/utils/aws-clients.ts": undefined }),
      ),
    ).toThrow(
      "src/resources/utils/aws-clients.ts exports no client of CloudWatchLogs",
    );
  });
});

describe("a package without the error mappers", () => {
  it("refuses to draft, since the draft imports the mappers from it", () => {
    expect(() =>
      draft(customDomain, options({ "src/api/errors.ts": undefined })),
    ).toThrow(
      "The package has no src/api/errors.ts, which the draft imports mapToStandardError, mapToStandardCreateError and mapToCreatedError from",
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
    for (const file of ["src/api/errors.ts", "src/api/r2.ts"]) {
      fs.writeFileSync(
        path.join(repo, "packages/cloudflare", file),
        packageFiles[file]!,
      );
    }
  });

  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it("writes the resource module when it doesn't exist", () => {
    const { file, written } = writeDraft(
      `${fixtures}cloudflare/r2/custom-domain.json`,
      repo,
    );

    expect(file).toBe(
      "packages/cloudflare/src/resources/r2/r2-custom-domain.ts",
    );
    expect(written).toBe(true);
  });

  it("never overwrites a file", () => {
    const resource = path.join(
      repo,
      "packages/cloudflare/src/resources/r2/r2-custom-domain.ts",
    );
    fs.writeFileSync(resource, "// owned by hand\n");

    const { file, written } = writeDraft(
      `${fixtures}cloudflare/r2/custom-domain.json`,
      repo,
    );

    expect(file).toBe(
      "packages/cloudflare/src/resources/r2/r2-custom-domain.ts",
    );
    expect(written).toBe(false);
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
