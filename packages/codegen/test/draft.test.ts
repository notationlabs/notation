import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "prettier";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadBlueprint, type Blueprint } from "../src/blueprint.ts";
import { draft, type AwsSdk, type DraftOptions } from "../src/draft.ts";
import { findAwsSdk, writeDraft } from "../src/write.ts";

const fixtures = fileURLToPath(
  new URL("fixtures/blueprints/", import.meta.url),
);
const packages = fileURLToPath(new URL("../../", import.meta.url));
const bucket = loadBlueprint(`${fixtures}cloudflare/r2/bucket.json`);
const customDomain = loadBlueprint(
  `${fixtures}cloudflare/r2/custom-domain.json`,
);
const logGroup = loadBlueprint(`${fixtures}aws/logs/log-group.json`);

const aws: AwsSdk = {
  sdkPackage: "@aws-sdk/client-cloudwatch-logs",
  client: "cloudWatchLogsClient",
  clientModule: "src/resources/utils/aws-clients",
};

// Options for a package that has `src/api/send.ts` and the given files.
function options(files: Record<string, string> = {}): DraftOptions {
  const all: Record<string, string> = { "src/api/send.ts": "", ...files };
  return {
    aws,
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

  it("makes each call with the function of the blueprint's client, and looks its errors up in the client", () => {
    expect(resource).toContain(
      'from "@notation/blueprints/cloudflare/r2/custom-domain";',
    );
    expect(resource).toContain(
      "await sendCreate(() => createCustomDomain(createRequest(params)), errors.createCustomDomain);",
    );
  });

  it("builds each request in the shape of the function's input", () => {
    expect(resource).toContain('"cf-r2-jurisdiction": params.Jurisdiction,');
    expect(resource).toContain("): CreateCustomDomainInput => ({");
  });

  it("reads a domain that the read doesn't find as not found", () => {
    expect(resource).toContain(
      'errors.getCustomDomain, { "not found": "return undefined" });',
    );
    expect(resource).toContain(
      "const readParams = (output: GetCustomDomainOutput) => ({",
    );
    expect(resource).toContain("ZoneName: output.result?.zoneName,");
  });

  it("names the client's type of a field's values, and checks that the picklist has every value", () => {
    expect(resource).toContain(
      'import { everyValue, resource, ResourceNotFoundError } from "@notation/resource";',
    );
    expect(resource).toMatch(
      /import \{[^}]*type CustomDomainMinTLS[^}]*\} from "@notation\/blueprints\/cloudflare\/r2\/custom-domain";/,
    );
    expect(resource).toContain("MinTLS?: CustomDomainMinTLS;");
    expect(resource).toContain(
      'v.picklist(everyValue<CustomDomainMinTLS>()(["1.0", "1.1", "1.2", "1.3"]))',
    );
    expect(resource).toContain("everyValue<CustomDomainStatusSsl>()");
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

  it("says that sendCreate takes over a bucket that exists", () => {
    expect(resource).toMatch(
      /TODO: sendCreate takes over the existing resource after an "already\s+\/\/\s+exists" error/,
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
      "() => updateBucket(updateRequest(key, params))",
    );
  });
});

describe("draft of the CloudWatch Logs log group blueprint", () => {
  const { path: modulePath, code: resource } = draft(logGroup, options());

  it("writes the resource module", async () => {
    expect(modulePath).toBe("src/resources/logs/cloud-watch-logs-log-group.ts");
    await expect(await formatted(resource)).toMatchFileSnapshot(
      "__snapshots__/aws/cloud-watch-logs-log-group.ts.snap",
    );
  });

  it("doesn't repeat the resource's name in the name of a value type", () => {
    expect(resource).toContain("LogGroupClass?: LogGroupClass;");
  });

  it("says to make the calls after the create's call inside afterCreate", () => {
    expect(resource).toMatch(
      /TODO: make the calls after CreateLogGroup inside afterCreate from\s+\/\/\s+@notation\/resource\./,
    );
  });

  it("makes each call with the SDK command of the service's client", () => {
    expect(resource).toContain(
      'import * as sdk from "@aws-sdk/client-cloudwatch-logs";',
    );
    expect(resource).toContain(
      'import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";',
    );
    expect(resource).toMatch(
      /import \{ errors, [^}]*\} from "@notation\/blueprints\/aws\/logs\/log-group";/,
    );
    expect(resource).toContain(
      "() => cloudWatchLogsClient().send(new sdk.CreateLogGroupCommand(createRequest(params))), errors.CreateLogGroup",
    );
    expect(resource).toContain("): sdk.CreateLogGroupCommandInput => ({");
  });

  it("finds the log group's entry in the list that the read returns, by its key", () => {
    expect(resource).toContain(
      "const entry = output?.logGroups?.find((entry) => entry.logGroupName === key.LogGroupName);",
    );
    expect(resource).toContain(
      'const readParams = (output: NonNullable<sdk.DescribeLogGroupsCommandOutput["logGroups"]>[number])',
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
      'errors.DeleteLogGroup, { "not found": "return undefined" });',
    );
  });

  it("makes the step without a condition, after the steps with one", () => {
    expect(resource).toContain("new sdk.DeleteLogGroupCommand(");
    expect(resource).toMatch(
      /TODO: before DeleteLogGroup, make PutLogGroupDeletionProtection when/,
    );
  });

  it("makes the update's first step that changes a param", () => {
    expect(resource).toContain("new sdk.AssociateKmsKeyCommand(");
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
      "The blueprint aws/logs/log-group has no calls",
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
      `The call ${blueprint.calls[0]!.name} has no function in the blueprint`,
    );
  });

  it("drafts when the draft doesn't make the call", () => {
    const { code } = draft(withoutFunction("listCustomDomains"), options());

    expect(code).toContain("() => getCustomDomain(keyRequest(key))");
  });
});

describe("an AWS blueprint without its SDK", () => {
  it("refuses to draft", () => {
    expect(() => draft(logGroup, { ...options(), aws: undefined })).toThrow(
      "The draft of aws/logs/log-group needs the AWS SDK package of CloudWatch Logs",
    );
  });
});

describe("a package without the runtime module", () => {
  it("refuses to draft, since the draft imports send and sendCreate from it", () => {
    expect(() =>
      draft(customDomain, { related: new Map(), existing: () => undefined }),
    ).toThrow(
      "The package has no src/api/send.ts, which the draft imports send and sendCreate from",
    );
  });
});

describe("findAwsSdk", () => {
  it("finds the SDK package with the blueprint's commands, and the client module's function for its client", () => {
    expect(findAwsSdk(path.join(packages, "aws"), logGroup)).toEqual(aws);
  });

  it("refuses a blueprint whose commands no SDK dependency has", () => {
    const blueprint: Blueprint = structuredClone(logGroup);
    blueprint.calls[0]!.name = "CreateQueue";

    expect(() => findAwsSdk(path.join(packages, "aws"), blueprint)).toThrow(
      /No @aws-sdk\/client-\* dependency of .* has the commands of aws\/logs\/log-group/,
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
      path.join(repo, "packages/cloudflare/src/api/send.ts"),
      "",
    );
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
