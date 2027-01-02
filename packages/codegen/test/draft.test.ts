import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "prettier";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  loadBlueprint,
  type Blueprint,
  type CallRef,
  type Claim,
  type Field,
  type RejectedInput,
} from "../src/blueprint.ts";
import { draft, draftPaths, type DraftOptions } from "../src/draft.ts";
import { writeDraft } from "../src/write.ts";

const fixtures = fileURLToPath(
  new URL("fixtures/blueprints/", import.meta.url),
);
const bucket = loadBlueprint(`${fixtures}cloudflare/r2/bucket.json`);
const customDomain = loadBlueprint(
  `${fixtures}cloudflare/r2/custom-domain.json`,
);
const logGroup = loadBlueprint(`${fixtures}aws/cloudwatch-logs/log-group.json`);
const rule = loadBlueprint(`${fixtures}aws/eventbridge/rule.json`);
const secret = loadBlueprint(`${fixtures}cloudflare/secrets-store/secret.json`);

// Options for a package that has the given files.
function options(files: string[] = []): DraftOptions {
  return {
    related: new Map([[bucket.id, bucket]]),
    exists: (file) => files.includes(file),
  };
}

const claim: Claim = { statement: "A claim that a test needs." };

const formatted = (code: string) => format(code, { parser: "typescript" });

describe("draft of the R2 custom domain blueprint", () => {
  const withBucket = ["src/resources/r2/r2-bucket.ts"];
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

  it("throws what mapToStandardCreateError returns for the errors that the create doesn't handle", () => {
    expect(resource).toContain(
      'import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";',
    );
    expect(resource).toMatch(
      /createCustomDomain\(createRequest\(params\)\);\n\s+\} catch \(error\) \{\n\s+throw mapToStandardCreateError\(error\);/,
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
      'import { matchError } from "@notation/blueprints-core";',
    );
    expect(resource).toContain(
      "const known = matchError(error, r2.getCustomDomain);",
    );
    expect(resource).toContain('if (known?.kind !== "not found") {');
    expect(resource).toContain("throw mapToStandardError(error, { known });");
  });

  it("reads the result that the method returns, without Cloudflare's envelope", () => {
    expect(resource).toContain(
      "const readParams = (output: GetCustomDomainOutput) => ({",
    );
    expect(resource).toContain("ZoneName: output.zoneName,");
  });

  it("types a field with values, and checks it, by the blueprint's values", () => {
    expect(resource).toContain(
      'import { values } from "@notation/blueprints-cloudflare/r2/custom-domain";',
    );
    expect(resource).toContain('MinTLS?: (typeof values)["minTLS"][number];');
    expect(resource).toContain("v.picklist(values.minTLS)");
    expect(resource).toContain('v.picklist(values["status.ssl"])');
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
      /TODO: mapToStandardCreateError returns ResourceAlreadyExistsError after\s+\/\/\s+an "already exists" error, and deploy takes the existing resource over\./,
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

  it("says to make the calls after the create's call in a try that throws what mapToCreatedError returns", () => {
    expect(resource).toMatch(
      /TODO: make the calls after CreateLogGroup in a try whose catch ends with\s+\/\/\s+throw mapToCreatedError\(error\)\./,
    );
  });

  it("makes each call with the method of the package's client of the service", () => {
    expect(resource).toContain(
      'import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";',
    );
    expect(resource).toContain(
      "await cloudWatchLogs.createLogGroup(createRequest(params));",
    );
    expect(resource).toContain("): CreateLogGroupInput => ({");
    expect(resource).not.toContain("@aws-sdk");
    expect(resource).not.toContain("sdk.");
  });

  it("gets the client once at the start of each operation", () => {
    const gets = resource.match(/cloudWatchLogsClient\(\)/g) ?? [];
    const locals =
      resource.match(/const cloudWatchLogs = cloudWatchLogsClient\(\);/g) ?? [];

    expect(locals).toHaveLength(4);
    expect(gets).toHaveLength(locals.length);
  });

  it("imports matchError from the core package, the methods' types from the service's package, and the values from the blueprint's module", () => {
    expect(resource).toContain(
      'import { matchError } from "@notation/blueprints-core";',
    );
    expect(resource).toMatch(
      /import type \{[^}]*CreateLogGroupInput[^}]*\} from "@notation\/blueprints-aws-cloudwatch-logs";/,
    );
    expect(resource).toContain(
      'import { values } from "@notation/blueprints-aws-cloudwatch-logs/log-group";',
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
      "const known = matchError(error, cloudWatchLogs.deleteLogGroup);",
    );
    expect(resource).toContain('if (known?.kind === "not found") return;');
  });

  it("makes the step without a condition, after the steps with one", () => {
    expect(resource).toContain("await cloudWatchLogs.deleteLogGroup(");
    expect(resource).toMatch(
      /TODO: before DeleteLogGroup, make PutLogGroupDeletionProtection when/,
    );
  });

  it("makes the update's first step that changes a param", () => {
    expect(resource).toContain("await cloudWatchLogs.associateKmsKey(");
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
      { oneOfCalls: ["DisassociateKmsKey"], when: "kmsKeyId is removed" },
    ];
    const resource = draft(blueprint, options()).code;

    expect(resource).toContain("TODO: write the update.");
    expect(resource).not.toContain("update: async");
    expect(resource).toContain(
      'KmsKeyId: {\n    propertyType: "param",\n    presence: "optional",\n    immutable: true,',
    );
  });
});

describe("a step with alternative calls", () => {
  const blueprint: Blueprint = structuredClone(logGroup);
  const update = blueprint.operations.find(
    (operation) => operation.name === "update",
  )!;
  update.steps = [
    { oneOfCalls: ["AssociateKmsKey", "PutRetentionPolicy"] },
    { oneOfCalls: ["DisassociateKmsKey", "DeleteRetentionPolicy"], when: "x" },
  ];
  const resource = draft(blueprint, options()).code;

  it("makes the first call, with a TODO that names the others", () => {
    expect(resource).toContain("await cloudWatchLogs.associateKmsKey(");
    expect(resource).toMatch(
      /TODO: PutRetentionPolicy can make the step instead of AssociateKmsKey/,
    );
  });

  it("names every alternative of the other steps", () => {
    expect(resource).toMatch(
      /TODO: after AssociateKmsKey, make DisassociateKmsKey or\s+\/\/\s+DeleteRetentionPolicy when x/,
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

describe("a blueprint of another provider than AWS with a call without a clientFunction", () => {
  const withoutFunction = (name: string) => {
    const blueprint: Blueprint = structuredClone(customDomain);
    delete blueprint.calls.find((call) => call.clientFunction === name)!
      .clientFunction;
    return blueprint;
  };

  it("refuses to draft when the draft makes the call", () => {
    const blueprint = withoutFunction("createCustomDomain");

    expect(() => draft(blueprint, options())).toThrow(
      `The call ${blueprint.calls[0]!.name} has no clientFunction in the blueprint, so the client of R2 has no method for it`,
    );
  });

  it("drafts when the draft doesn't make the call", () => {
    const { code } = draft(withoutFunction("listCustomDomains"), options());

    expect(code).toContain("await r2.getCustomDomain(keyRequest(key));");
  });
});

/**
 * Returns a copy of the blueprint with the fields at the top level given new
 * types.
 */
function retyped(blueprint: Blueprint, types: Record<string, string>) {
  const copy: Blueprint = structuredClone(blueprint);
  for (const field of copy.fields) {
    if (types[field.name]) field.type = types[field.name]!;
  }
  return copy;
}

describe("a constraint with a line break in its pattern", () => {
  it("stays in the comment", async () => {
    const copy: Blueprint = structuredClone(customDomain);
    copy.fields.find(({ name }) => name === "domain")!.constraints =
      "matching ^[\t\n\r -~]+$";
    const { code } = draft(copy, options());

    expect(code).toContain("matching ^[\\t\\n\\r -~]+$");
    await expect(formatted(code)).resolves.toBeDefined();
  });
});

describe("a timestamp field", () => {
  it("is a Date in an AWS draft, as the AWS SDK returns it", () => {
    const { code } = draft(
      retyped(logGroup, { creationTime: "timestamp" }),
      options(),
    );

    expect(code).toContain("  CreationTime?: Date;");
    expect(code).toMatch(/CreationTime: \{[^}]*value: v\.date\(\),/);
  });

  it("is a string in a Cloudflare draft, as Cloudflare's API returns it", () => {
    const { code } = draft(
      retyped(customDomain, { zoneName: "timestamp" }),
      options(),
    );

    expect(code).toContain("  ZoneName?: string;");
    expect(code).toMatch(/ZoneName: \{[^}]*value: v\.string\(\),/);
  });
});

describe("a map of maps", () => {
  const { code } = draft(
    retyped(logGroup, { tags: "map<string, map<string, string>>" }),
    options(),
  );

  it("is a record of records in the param's type", () => {
    expect(code).toContain("  Tags?: Record<string, Record<string, string>>;");
  });

  it("is checked as a record of records", () => {
    expect(code).toMatch(
      /Tags: \{[^}]*value: v\.record\(v\.string\(\), v\.record\(v\.string\(\), v\.string\(\)\)\),/,
    );
  });

  it("is refused in a list, or with keys that aren't strings, as the schema refuses it", () => {
    for (const type of [
      "list<map<string, string>>",
      "map<string, map<string, map<string, string>>>",
      "map<string, map<integer, string>>",
    ]) {
      expect(() => draft(retyped(logGroup, { tags: type }), options())).toThrow(
        `Unknown field type ${type}`,
      );
    }
  });
});

/**
 * Returns a copy of the bucket blueprint whose call sends the given fields
 * too, as `[path, field]`.
 */
function sendingInside(call: string, sends: [string, string][]) {
  const copy: Blueprint = structuredClone(bucket);
  copy.calls
    .find((entry) => entry.name === call)!
    .sends.push(...sends.map(([path, field]) => ({ path, field })));
  return copy;
}

describe("a create that sends fields inside an object", () => {
  const post = "POST /accounts/{account_id}/r2/buckets";

  it("makes the object a param, and sends the fields in one object, left out when the param is unset", () => {
    const { code } = draft(
      sendingInside(post, [["local_uploads.enabled", "localUploads.enabled"]]),
      options(),
    );

    expect(code).toMatch(/^\s+LocalUploads: \{/m);
    expect(code).toContain(
      "local_uploads: params.LocalUploads && { enabled: params.LocalUploads.enabled, }",
    );
  });

  it("reads a field inside an optional object of the param through ?.", () => {
    const { code } = draft(
      sendingInside(post, [["sippy.provider", "sippy.source.provider"]]),
      options(),
    );

    expect(code).toContain(
      "sippy: params.Sippy && { provider: params.Sippy.source?.provider, }",
    );
  });

  it("names the fields of the object that it doesn't send, with a TODO", () => {
    const { code } = draft(
      sendingInside(post, [["sippy.provider", "sippy.source.provider"]]),
      options(),
    );

    expect(code).toMatch(
      /TODO: POST \/accounts\/\{account_id\}\/r2\/buckets doesn't send\s+\/\/\s+sippy\.source\.bucket, [^]*?sippy\.destination, which the value accepts\./,
    );
  });

  it("sends each field on its own when the fields aren't in one object of the request", () => {
    const { code } = draft(
      sendingInside(post, [
        ["provider", "sippy.source.provider"],
        ["destination_provider", "sippy.destination.provider"],
      ]),
      options(),
    );

    expect(code).toContain("provider: params.Sippy?.source?.provider,");
    expect(code).toContain(
      "destination_provider: params.Sippy?.destination?.provider,",
    );
  });

  it("is refused for a field of a list's entries, which the request can't set", () => {
    expect(() =>
      draft(
        sendingInside(post, [["cors_rule_id", "cors.rules[].id"]]),
        options(),
      ),
    ).toThrow(
      `${post} sends cors.rules[].id, a field of an entry of a list in cors, which the request can't set`,
    );
  });

  it("leaves out of the update the fields inside an immutable param, with a TODO", () => {
    const patch = "PATCH /accounts/{account_id}/r2/buckets/{bucket_name}";
    const blueprint = sendingInside(post, [
      ["local_uploads.enabled", "localUploads.enabled"],
    ]);
    blueprint.calls
      .find((entry) => entry.name === patch)!
      .sends.push({
        path: "local_uploads.enabled",
        field: "localUploads.enabled",
      });
    const localUploads = blueprint.fields.find(
      (field) => field.name === "localUploads",
    )!;
    localUploads.fields!.find((field) => field.name === "enabled")!.updatedBy =
      [patch];
    const { code } = draft(blueprint, options());

    expect(code.match(/const updateRequest = [^;]*;/)![0]).not.toContain(
      "local_uploads",
    );
    expect(code).toMatch(
      /TODO: PATCH \/accounts\/\{account_id\}\/r2\/buckets\/\{bucket_name\} changes\s+\/\/\s+localUploads\.enabled, which the update doesn't send, since the param is\s+\/\/\s+immutable\./,
    );
  });
});

/**
 * Returns a copy of the log group blueprint with a list param `layers`,
 * whose entries have the inputs `arn` and `weight` and the output `size`,
 * that CreateLogGroup sends as `[path, field]`.
 */
function sendingEntries(sends: [string, string][]) {
  const copy: Blueprint = structuredClone(logGroup);
  const input = (name: string, type: string) => ({
    name,
    type,
    role: "input" as const,
    notes: [],
  });
  copy.fields.push({
    ...input("layers", "list<object>"),
    fields: [
      input("arn", "string"),
      input("weight", "integer"),
      { ...input("size", "long"), role: "output" },
    ],
  });
  copy.calls
    .find((entry) => entry.name === "CreateLogGroup")!
    .sends.push(...sends.map(([path, field]) => ({ path, field })));
  return copy;
}

describe("a create that sends a list built from the entries of a list param", () => {
  it("sends a member of each entry as the request's entry", () => {
    const { code } = draft(
      sendingEntries([["Layers[]", "layers[].arn"]]),
      options(),
    );

    expect(code).toContain("Layers: params.Layers?.map((entry) => entry.arn),");
  });

  it("sends an object for each entry when the request's entries have members", () => {
    const { code } = draft(
      sendingEntries([
        ["Layers[].Id", "layers[].arn"],
        ["Layers[].Weight", "layers[].weight"],
      ]),
      options(),
    );

    expect(code).toContain(
      "Layers: params.Layers?.map((entry) => ({ Id: entry.arn, Weight: entry.weight, })),",
    );
  });

  it("is refused when the request has no list for the entries", () => {
    expect(() =>
      draft(sendingEntries([["LayerArn", "layers[].arn"]]), options()),
    ).toThrow(
      "CreateLogGroup sends layers[].arn, a field of an entry of a list in layers, which the request can't set",
    );
  });
});

/**
 * Returns a copy of the log group blueprint whose calls other than the create
 * address the log group by `logGroupArn`, an output, in place of its name.
 */
function addressedByArn({
  identity,
  returned,
}: {
  /** Whether the ARN is the identity too. */
  identity: boolean;
  /** Whether CreateLogGroup returns the ARN. */
  returned: boolean;
}) {
  const copy: Blueprint = structuredClone(logGroup);
  const call = (name: string) => copy.calls.find((c) => c.name === name)!;
  if (returned) {
    call("CreateLogGroup").returns.push({
      path: "logGroupArn",
      field: "logGroupArn",
    });
  }
  for (const other of copy.calls) {
    if (other.name === "CreateLogGroup") continue;
    for (const entry of other.sends) {
      if ("field" in entry && entry.field === "logGroupName") {
        entry.field = "logGroupArn";
      }
    }
  }
  if (identity) copy.identity.fields = ["logGroupArn"];
  return copy;
}

describe("a key that the provider assigns", () => {
  const { code } = draft(
    addressedByArn({ identity: true, returned: true }),
    options(),
  );

  it("is a computed primary key, in the key's type and not the params'", () => {
    expect(code).toMatch(
      /LogGroupArn: \{\s+propertyType: "computed",\s+presence: "required",\s+primaryKey: true,/,
    );
    expect(code).toMatch(/LogGroupKey = \{\s+LogGroupArn: string;\s+\};/);
    expect(code).not.toMatch(/CreateParams = \{[^}]*LogGroupArn/);
    expect(code).not.toMatch(/ReadResult = \{[^}]*LogGroupArn/);
  });

  it("is returned by the create, from the create call's answer", () => {
    expect(code).toContain(
      "const output = await cloudWatchLogs.createLogGroup(createRequest(params));",
    );
    expect(code).toContain("return { LogGroupArn: output.logGroupArn };");
  });

  it("is looked up by a find that the draft leaves to write, with a TODO", () => {
    expect(code).toMatch(
      /TODO: write find, which returns the key of the resource that a create with\s+\/\/\s+the params makes, since AWS assigns LogGroupArn\./,
    );
  });

  it("is refused when the create doesn't return it", () => {
    expect(() =>
      draft(addressedByArn({ identity: true, returned: false }), options()),
    ).toThrow(
      "CreateLogGroup doesn't return logGroupArn, a key that AWS assigns",
    );
  });
});

describe("a key whose assigned field the blueprint lists first", () => {
  it("has the assigned field as its primary key", () => {
    const copy = addressedByArn({ identity: true, returned: true });
    copy.identity.fields = ["logGroupArn", "logGroupName"];
    const { code } = draft(copy, options());

    expect(code).toMatch(
      /LogGroupArn: \{\s+propertyType: "computed",\s+presence: "required",\s+primaryKey: true,/,
    );
    expect(code).toMatch(/LogGroupName: \{[^}]*secondaryKey: true,/);
  });

  it("is refused when the provider assigns two fields of the key", () => {
    const copy = addressedByArn({ identity: true, returned: true });
    copy.identity.fields = ["logGroupArn", "arn"];
    expect(() => draft(copy, options())).toThrow(
      "AWS assigns logGroupArn and arn, but it can assign only one field of the key",
    );
  });
});

describe("a field that the update sends and the create doesn't", () => {
  const put = customDomain.operations.find(({ name }) => name === "update")!
    .steps[0]!.oneOfCalls[0];
  const withField = (
    onOmittedFields?: "kept" | "removed",
    required = false,
  ) => {
    const copy: Blueprint = structuredClone(customDomain);
    // The draft makes a conditional update only if it can send every field.
    delete copy.operations.find(({ name }) => name === "update")!.steps[0]!
      .when;
    const call = copy.calls.find((entry) => entry.name === put)!;
    call.sends.push({ path: "paused", field: "paused" });
    if (onOmittedFields) call.onOmittedFields = onOmittedFields;
    else delete call.onOmittedFields;
    copy.fields.push({
      name: "paused",
      type: "boolean",
      role: "input",
      notes: [],
      updatedBy: [put],
      requiredBy: required ? [{ call: put }] : undefined,
    });
    return copy;
  };
  const paused = (blueprint: Blueprint) =>
    draft(blueprint, options()).omitted.find(({ path }) => path === "paused");

  it("is left out of the update, with the reason", () => {
    expect(paused(withField("kept"))?.reason).toBe(
      "since the create doesn't send paused",
    );
    expect(paused(withField())?.reason).toContain(
      "The blueprint doesn't record whether",
    );
  });

  it("is refused when the update requires it or clears it", () => {
    expect(() => paused(withField("kept", true))).toThrow(
      `${put} sends paused, which the request can't set`,
    );
    expect(() => paused(withField("removed"))).toThrow(
      "removes the value when the request leaves it out",
    );
  });
});

describe("a read that addresses the resource by an output that the create returns", () => {
  const { code } = draft(
    addressedByArn({ identity: false, returned: true }),
    options(),
  );

  it("makes the output the key, in place of the identity's field, with a TODO", () => {
    expect(code).toMatch(/LogGroupKey = \{\s+LogGroupArn: string;\s+\};/);
    expect(code).toMatch(
      /TODO: the key is LogGroupArn, in place of LogGroupName of the blueprint's\s+\/\/\s+identity, since the read addresses the resource by it\./,
    );
    expect(code).toContain("logGroupIdentifiers: [key.LogGroupArn]");
  });

  it("makes the identity's field a param", () => {
    expect(code).toMatch(
      /LogGroupName: \{\s+propertyType: "param",\s+presence: "required",\s+immutable: true,\s+value/,
    );
  });

  it("keeps the identity's key when the read sends it", () => {
    const { code } = draft(logGroup, options());
    expect(code).toMatch(/LogGroupKey = \{\s+LogGroupName: string;\s+\};/);
  });
});

describe("a create whose body is a list of resources", () => {
  const post =
    "POST /accounts/{account_id}/secrets_store/stores/{store_id}/secrets";
  const { code } = draft(secret, options());

  it("sends the resource as the list's one entry", () => {
    expect(code).toContain(
      "body: [{ name: params.SecretName, value: params.Value, comment: params.Comment, scopes: params.Scopes, }],",
    );
  });

  it("checks that the answer has one entry, and returns the key from it", () => {
    expect(code).toContain(
      "const output = await secretsStore.createSecrets(createRequest(params));",
    );
    expect(code).toContain("if (output.length !== 1) {");
    expect(code).toContain("return { SecretId: output[0]!.id };");
  });

  it("is refused when the key is in a list of the answer, but the body isn't a list", () => {
    const blueprint: Blueprint = structuredClone(secret);
    const create = blueprint.calls.find((call) => call.name === post)!;
    create.sends = create.sends.map((entry) => ({
      ...entry,
      path: entry.path.replace(/^\$\[\]\./, ""),
    }));

    expect(() => draft(blueprint, options())).toThrow(
      `${post} returns id at result[].id, in a list, so the draft can't tell which entry is the resource's`,
    );
  });

  it("is refused for a call other than the create, which would send every entry", () => {
    const blueprint: Blueprint = structuredClone(secret);
    const patch = blueprint.calls.find(
      (call) => call.clientFunction === "updateSecret",
    )!;
    patch.sends = patch.sends.map((entry) =>
      entry.path === "value" ? { ...entry, path: "$[].value" } : entry,
    );

    expect(() => draft(blueprint, options())).toThrow(
      "sends body[].value, but [] means every entry of a list",
    );
  });
});

describe("an update call that sends an immutable param", () => {
  // EventBridge's PutRule creates and updates a rule, and sends Tags, which
  // only TagResource and UntagResource of the event bus change.
  const withUpdatedBy = (updatedBy: CallRef[] | undefined) => {
    const blueprint: Blueprint = structuredClone(rule);
    const tags = blueprint.fields.find((field) => field.name === "Tags")!;
    tags.updatedBy = updatedBy as Field["updatedBy"];
    return blueprint;
  };

  it("is refused when the blueprint doesn't record which calls change the param", () => {
    expect(() => draft(withUpdatedBy(undefined), options())).toThrow(
      "PutRule sends Tags, which the update can't send, since the param is immutable. The blueprint doesn't record that PutRule leaves Tags unchanged",
    );
  });

  it("is refused when the blueprint records only other calls that change the param, as the list needn't be complete", () => {
    expect(() =>
      draft(
        withUpdatedBy([
          { blueprintId: "aws/eventbridge/event-bus", call: "TagResource" },
          { blueprintId: "aws/eventbridge/event-bus", call: "UntagResource" },
        ]),
        options(),
      ),
    ).toThrow(
      "The blueprint doesn't record that PutRule leaves Tags unchanged",
    );
  });

  const ignoredBy = (calls: [string, ...string[]]) => {
    const blueprint = withUpdatedBy(undefined);
    blueprint.fields.find((field) => field.name === "Tags")!.ignoredOnUpdateBy =
      {
        calls,
        claims: { ignored: claim },
      };
    return blueprint;
  };

  it("leaves the param out, with a TODO, when the call ignores it on an existing resource", () => {
    const { code, omitted } = draft(ignoredBy(["PutRule"]), options());

    expect(code).toContain("Tags: params.Tags,");
    expect(code.match(/const updateRequest = [^;]*;/)![0]).not.toContain(
      "Tags",
    );
    expect(code).toMatch(
      /TODO: PutRule sends it, and the update leaves it out, since PutRule doesn't\s+\/\/\s+change it\./,
    );
    expect(omitted).toContainEqual({
      operation: "update",
      call: "PutRule",
      path: "Tags",
      reason: "since the param is immutable, and PutRule doesn't change it",
    });
  });

  it("is refused when the param is ignored by another call than the update's", () => {
    expect(() => draft(ignoredBy(["TagResource"]), options())).toThrow(
      "The blueprint doesn't record that PutRule leaves Tags unchanged",
    );
  });

  it("leaves the param out, with a TODO, when no call changes it", () => {
    const blueprint = withUpdatedBy(undefined);
    blueprint.fields.find((field) => field.name === "Tags")!.createOnly = true;
    const { code } = draft(blueprint, options());

    expect(code.match(/const updateRequest = [^;]*;/)![0]).not.toContain(
      "Tags",
    );
    expect(code).toMatch(
      /TODO: PutRule sends it, and the update leaves it out, since PutRule doesn't\s+\/\/\s+change it\./,
    );
  });
});

describe("a binary field", () => {
  const { code } = draft(retyped(logGroup, { kmsKeyId: "binary" }), options());

  it("is a string param, as a param can't hold bytes", () => {
    expect(code).toContain("  KmsKeyId: string;");
    expect(code).toMatch(/KmsKeyId: \{[^}]*value: v\.string\(\),/);
  });

  it("is sent as the UTF-8 bytes of the string, and read as UTF-8 text, with a TODO", () => {
    expect(code).toContain("kmsKeyId: utf8Bytes(params.KmsKeyId),");
    expect(code).toContain("KmsKeyId: utf8Text(output.kmsKeyId),");
    expect(code).toContain(
      "return text === undefined ? undefined : new TextEncoder().encode(text);",
    );
    expect(code).toContain("// TODO: a binary field is a string param");
  });

  it("is converted in each entry of a list param that is sent whole", () => {
    const blueprint = sendingEntries([["Layers", "layers"]]);
    blueprint.fields
      .find((field) => field.name === "layers")!
      .fields!.find((field) => field.name === "arn")!.type = "binary";
    const { code } = draft(blueprint, options());

    expect(code).toContain(
      "Layers: params.Layers?.map((entry0) => entry0 && { ...entry0, arn: utf8Bytes(entry0.arn) }),",
    );
  });

  it("leaves out the helpers when no field is binary", () => {
    expect(draft(logGroup, options()).code).not.toContain("utf8Bytes");
  });
});

describe("an input enum with values that only a read returns", () => {
  const blueprint: Blueprint = structuredClone(logGroup);
  blueprint.fields.find(
    (field) => field.name === "logGroupClass",
  )!.readOnlyValues = { values: ["DELIVERY"] };
  const { code } = draft(blueprint, options());

  it("leaves them out of the param's type and validator, as a request can't send them", () => {
    expect(code).toContain(
      'LogGroupClass?: Exclude<(typeof values)["logGroupClass"][number], "DELIVERY">;',
    );
    expect(code).toContain(
      'value: v.picklist(["STANDARD", "INFREQUENT_ACCESS", "ESSENTIALS"]),',
    );
  });
});

describe("an object whose members are required by the values of a sibling enum", () => {
  // A list param `rules` of entries with an enum `kind`, `size`, which kind
  // `big` requires and alone accepts, and `unit`, which `size` requires.
  const rules = () => {
    const blueprint = sendingEntries([]);
    const input = (name: string, type: string, rest: Partial<Field> = {}) => ({
      name,
      type,
      role: "input" as const,
      notes: [],
      ...rest,
    });
    blueprint.fields.push(
      input("rules", "list<object>", {
        fields: [
          input("kind", "enum", {
            values: ["big", "small"],
            requiredBy: [{ call: "CreateLogGroup" }],
          }),
          input("size", "integer", {
            requiredWhen: { field: "rules[].kind", is: ["big"] },
            acceptedWhen: { field: "rules[].kind", is: ["big"] },
          }),
          input("unit", "string", {
            requiredWhen: { field: "rules[].size", set: true },
          }),
        ],
      }) as Field,
    );
    blueprint.calls
      .find((call) => call.name === "CreateLogGroup")!
      .sends.push({ path: "rules", field: "rules" });
    return draft(blueprint, options()).code;
  };
  const code = rules();

  it("is checked by a variant on the enum, with the members that each value accepts", () => {
    expect(code).toMatch(
      /v\.variant\("kind", \[\s+v\.object\(\{\s+kind: v\.literal\("big"\),\s+size: v\.pipe\(v\.number\(\), v\.integer\(\)\),\s+unit: v\.optional\(v\.string\(\)\),\s+\}\),\s+v\.object\(\{\s+kind: v\.literal\("small"\),\s+unit: v\.optional\(v\.string\(\)\),\s+\}\),\s+\]\)/,
    );
  });

  it("reports a condition on another field, which the variant doesn't check", () => {
    expect(code).toMatch(
      /TODO: rules\[\]\.unit: optional, since the validator can't check that it is\s+\/\/\s+required when rules\[\]\.size is set\./,
    );
    expect(code).not.toContain("TODO: rules[].size: optional");
  });
});

describe("a send that the request leaves out", () => {
  it("is named in a TODO of the operation, with the call's text, when no field maps it", () => {
    const { code, omitted } = draft(logGroup, options());

    expect(code).toMatch(
      /TODO: the request of DescribeLogGroups leaves out limit, which no field\s+\/\/\s+maps\./,
    );
    expect(omitted).toContainEqual({
      operation: "read",
      call: "DescribeLogGroups",
      path: "limit",
      reason: expect.stringMatching(/^which no field maps/),
    });
  });

  it("says when the call requires it", () => {
    const blueprint: Blueprint = structuredClone(logGroup);
    const limit = blueprint.calls
      .find((call) => call.name === "DescribeLogGroups")!
      .sends.find((entry) => entry.path === "limit")!;
    Object.assign(limit, { required: true });

    expect(draft(blueprint, options()).omitted).toContainEqual(
      expect.objectContaining({
        path: "limit",
        reason: expect.stringMatching(
          /^which no field maps, though DescribeLogGroups requires it/,
        ),
      }),
    );
  });

  it("is named when a request built from the key leaves out a field", () => {
    expect(draft(logGroup, options()).omitted).toContainEqual({
      operation: "read",
      call: "DescribeLogGroups",
      path: "logGroupClass",
      reason: "since the request is built from the key",
    });
  });

  it("is named when the create can send an output, which the params don't have", () => {
    const blueprint: Blueprint = structuredClone(logGroup);
    blueprint.calls
      .find((call) => call.name === "CreateLogGroup")!
      .sends.push({ path: "arn", field: "arn" });
    const { code, omitted } = draft(blueprint, options());

    expect(code).not.toContain("params.Arn");
    expect(omitted).toContainEqual({
      operation: "create",
      call: "CreateLogGroup",
      path: "arn",
      reason: "since arn is an output, which the params don't have",
    });
  });

  it("isn't named when the request sends its members", () => {
    const { omitted } = draft(secret, options());
    expect(omitted.map((entry) => entry.path)).not.toContain("$");
  });
});

describe("a json field", () => {
  it("takes any value", () => {
    const { code } = draft(
      retyped(logGroup, { tags: "map<string, json>" }),
      options(),
    );

    expect(code).toContain("  Tags?: Record<string, any>;");
    expect(code).toMatch(
      /Tags: \{[^}]*value: v\.record\(v\.string\(\), v\.any\(\)\),/,
    );
  });
});

describe("the client of a service", () => {
  const ofService = (blueprint: Blueprint, service: string, id?: string) =>
    draft(
      { ...structuredClone(blueprint), service, id: id ?? blueprint.id },
      options(),
    ).code;

  it("is named in camelCase in an AWS draft, with a leading acronym in lower case", () => {
    const iam = ofService(logGroup, "IAM");
    expect(iam).toContain(
      'import { iamClient } from "src/resources/utils/aws-clients";',
    );
    expect(iam).toContain("const iam = iamClient();");

    const apiGateway = ofService(logGroup, "API Gateway V2");
    expect(apiGateway).toContain(
      'import { apiGatewayV2Client } from "src/resources/utils/aws-clients";',
    );
    expect(apiGateway).toContain("const apiGatewayV2 = apiGatewayV2Client();");
  });

  it("is the service's id in camelCase in a Cloudflare draft", () => {
    const code = ofService(
      customDomain,
      "Secrets Store",
      "cloudflare/secrets-store/custom-domain",
    );

    expect(code).toContain(
      'import { secretsStore } from "src/api/secrets-store";',
    );
    expect(code).toContain("await secretsStore.createCustomDomain(");
  });
});

/**
 * Returns a copy of the custom domain blueprint whose read returns the given
 * entries.
 */
function readReturns(returns: (path: string) => string) {
  const blueprint: Blueprint = structuredClone(customDomain);
  const read = blueprint.calls.find(
    (call) => call.clientFunction === "getCustomDomain",
  )!;
  read.returns = read.returns.map((entry) => ({
    ...entry,
    path: returns(entry.path),
  }));
  return draft(blueprint, options()).code;
}

describe("a Cloudflare read that returns a list without pages", () => {
  const resource = readReturns((path) =>
    path.replace(/^result\./, "result[]."),
  );

  it("reads the entries of the list that the method returns", () => {
    expect(resource).toContain(
      "const readParams = (output: GetCustomDomainOutput[number]) => ({",
    );
    expect(resource).toContain("ZoneName: output.zoneName,");
  });

  it("finds the resource's entry in the list by its key", () => {
    expect(resource).toContain(
      "const entry = output?.find((entry) => entry.domain === key.Domain);",
    );
  });
});

describe("a Cloudflare read that returns bytes", () => {
  it("reads them from the body that the method returns", () => {
    const resource = readReturns((path) =>
      path === "result.zoneName" ? "$" : path,
    );

    expect(resource).toContain("ZoneName: output.body,");
    expect(resource).not.toContain("output.$");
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

  /** Copies the blueprint to `file` in the repo, and returns its path. */
  const install = (blueprint: Blueprint, file: string) => {
    const full = path.join(repo, file);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, JSON.stringify(blueprint));
    return full;
  };

  it("takes a blueprint at its path in the Cloudflare package, and finds a related blueprint in it", () => {
    const blueprints =
      "packages/cloudflare/node_modules/@notation/blueprints-cloudflare";
    install(bucket, `${blueprints}/r2/bucket.json`);
    const file = install(customDomain, `${blueprints}/r2/custom-domain.json`);
    fs.writeFileSync(
      path.join(repo, "packages/cloudflare/src/resources/r2/r2-bucket.ts"),
      "",
    );

    const { file: written } = writeDraft(file, repo);

    expect(fs.readFileSync(path.join(repo, written), "utf8")).toContain(
      "bucket: R2BucketInstance;",
    );
  });

  it("takes a blueprint at its path in an AWS package, and finds a related blueprint in the package of its service", () => {
    const blueprints = "packages/aws/node_modules/@notation";
    const key: Blueprint = {
      ...structuredClone(logGroup),
      id: "aws/kms/key",
      service: "KMS",
    };
    install(key, `${blueprints}/blueprints-aws-kms/key.json`);
    const file = install(
      logGroup,
      `${blueprints}/blueprints-aws-cloudwatch-logs/log-group.json`,
    );
    const keyModule = path.join(repo, "packages/aws", draftPaths(key).resource);
    fs.mkdirSync(path.dirname(keyModule), { recursive: true });
    fs.writeFileSync(keyModule, "");

    const { file: written, written: wasWritten } = writeDraft(file, repo);

    expect(wasWritten).toBe(true);
    expect(fs.readFileSync(path.join(repo, written), "utf8")).not.toContain(
      "depend on aws/kms/key, which has no resource",
    );
  });
});

describe("a field that names a call of another blueprint of its service", () => {
  const patch = "PATCH /accounts/{account_id}/r2/buckets/{bucket_name}";
  const other = { blueprintId: "cloudflare/r2/other", call: patch };
  const blueprint: Blueprint = structuredClone(bucket);
  const field = (name: string) =>
    blueprint.fields.find((entry) => entry.name === name)!;
  const location = field("location");
  delete location.createOnly;
  location.updatedBy = [other];
  field("jurisdiction").rejectedInputs![0]!.calls = [
    "POST /accounts/{account_id}/r2/buckets",
    other,
  ];
  field("cors").updatedBy = [
    { blueprintId: "cloudflare/r2/other", call: "PutCors" },
  ];
  // The TODOs as one line, without the comment markers that wrap them.
  const todos = draft(blueprint, options()).code.replace(
    /\s*\n\s*\/\/\s*/g,
    " ",
  );

  it("is immutable when only the other blueprint's call changes it, even one with the update's name", () => {
    expect(todos).toContain(
      `immutable, since it is changed by ${patch} of cloudflare/r2/other, which the update doesn't make`,
    );
    expect(todos).toMatch(/Location: \{[^}]*immutable: true/);
  });

  it("names the other blueprint in a rejected input's calls", () => {
    expect(todos).toContain(
      `refuses in POST /accounts/{account_id}/r2/buckets, ${patch} of cloudflare/r2/other with`,
    );
  });

  it("names the other blueprint's call that sets a field that isn't a param", () => {
    expect(todos).toContain(
      "cors is not a param, since POST /accounts/{account_id}/r2/buckets doesn't send it. It is set by PUT /accounts/{account_id}/r2/buckets/{bucket_name}/cors, PutCors of cloudflare/r2/other",
    );
  });
});

describe("a value that the provider refuses", () => {
  // The TODO of the first refusal of `zoneId`, the only refusal left, with
  // `coverage` in place of what the blueprint records of the calls.
  const todo = (coverage: Partial<RejectedInput>) => {
    const blueprint: Blueprint = structuredClone(customDomain);
    for (const other of blueprint.fields) {
      if (other.name !== "zoneId") delete other.rejectedInputs;
    }
    const field = blueprint.fields.find((field) => field.name === "zoneId")!;
    const {
      calls: _,
      everySetter: __,
      ...rejected
    } = field.rejectedInputs![0]!;
    field.rejectedInputs = [{ ...rejected, ...coverage } as RejectedInput];
    const code = draft(blueprint, options()).code.replace(/\n\s*\/\/\s+/g, " ");
    return code.match(/TODO: Cloudflare refuses[^:]*/)![0];
  };

  it("names the calls that refuse it", () => {
    expect(
      todo({
        calls: [
          "POST /accounts/{account_id}/r2/buckets/{bucket_name}/domains/custom",
        ],
      }),
    ).toContain(
      "refuses in POST /accounts/{account_id}/r2/buckets/{bucket_name}/domains/custom with",
    );
  });

  it("says that every call that sets the field refuses it, when the blueprint proves it", () => {
    expect(todo({ everySetter: { claims: { refused: claim } } })).toContain(
      "refuses in every call that sets it with",
    );
  });

  it("says that at least one call refuses it, when the blueprint doesn't record which", () => {
    expect(todo({})).toContain(
      "refuses in at least one of the calls that set it with",
    );
  });
});

describe("an output that only a replace changes", () => {
  const proved = {
    note: "No update changes it.",
    claims: { immutable: claim },
  };
  // The draft of the log group, with `logGroupArn` and `creationTime`, typed
  // as a timestamp, marked immutable, and the draft from the item of `name`.
  const item = (name: string) => {
    const blueprint: Blueprint = structuredClone(logGroup);
    for (const field of blueprint.fields) {
      if (field.name === "logGroupArn") field.immutable = proved;
      if (field.name === "creationTime") {
        field.type = "timestamp";
        field.immutable = proved;
      }
    }
    const code = draft(blueprint, options()).code;
    return { code, schema: code.slice(code.indexOf(`  ${name}: {`)) };
  };

  it("is immutable in the schema", () => {
    expect(item("LogGroupArn").schema).toMatch(/^[^}]*immutable: true/);
  });

  it("is not immutable when it is a timestamp that the AWS client returns as a Date, with a TODO that says why", () => {
    const { code, schema } = item("CreationTime");
    expect(schema).not.toMatch(/^[^}]*immutable: true/);
    expect(code.replace(/\n\s*\/\/\s+/g, " ")).toContain(
      "TODO: creationTime is not immutable, though the blueprint says that only a replace changes it, as the check after an update counts an equal Date as changed.",
    );
  });

  it("is not immutable when the blueprint doesn't say so", () => {
    expect(draft(logGroup, options()).code).not.toMatch(
      /LogGroupArn: \{[^}]*immutable: true/,
    );
  });
});
