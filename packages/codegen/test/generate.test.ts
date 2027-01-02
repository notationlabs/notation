import {
  globSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { loadBlueprint } from "../src/blueprint.ts";
import { generate } from "../src/draft.ts";
import {
  checkGenerated,
  generateFile,
  resourceTypes,
} from "../src/generate.ts";
import {
  awsClientClass,
  isOptionalService,
  serviceNames,
} from "../src/services.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const installed =
  "packages/cloudflare/node_modules/@notation/blueprints-cloudflare";
const app = loadBlueprint(join(repo, installed, "flagship/app.json"));
const spec = { blueprint: app.id, deletes: "flags" };

// Generates every module again, so it takes longer with each new resource.
it("keeps every checked-in module reproducible", async () => {
  await checkGenerated(repo);
}, 180_000);

it("derives the key, client, default, update, clear and read from data", () => {
  const blueprint = structuredClone(app);
  const field = blueprint.fields.find((field) => field.name === "name")!;
  delete field.requiredBy;
  field.readWhenNeverSet = { value: "untitled" };
  const result = generate(blueprint, {
    ...spec,
    name: "FeatureApp",
    fields: { name: { name: "Title", clear: "untitled" } },
    outputs: ["created_at"],
  });
  expect(result.path).toBe("src/resources/flagship/feature-app.ts");
  expect(result.code).toContain("AppId: output.id");
  expect(result.code).toContain("AccountId: accountId()");
  expect(result.code).toContain('default: "untitled"');
  expect(result.code).toContain('name: params.Title ?? "untitled"');
  expect(result.code).toContain("Title: output.name");
  expect(result.code).toContain("CreatedAt: output.created_at");
  expect(result.code).toContain("readLag: 31");
  expect(result.code).toContain('deletes: "flags"');
  expect(result.code).not.toMatch(/TODO|UpdatedAt|untested: true/);
});

it("marks untested resources and keeps immutable inputs out of drift", () => {
  const kv = loadBlueprint(join(repo, installed, "kv/namespace.json"));
  const { code } = generate(kv, {
    blueprint: kv.id,
    level: "untested",
    deletes: "keys",
    fields: { jurisdiction: { rejectReplace: "Keep this jurisdiction." } },
  });
  expect(code).toContain("untested: true");
  expect(code).toContain("Untested. Replacement is disabled.");
  expect(code).toContain('rejectReplace: () => "Keep this jurisdiction."');
  expect(code).not.toContain("Jurisdiction: output.");
  expect(code).toContain('if (known?.kind === "already exists") throw error;');
  expect(code).not.toContain("find:");
});

it("refuses unresolved choices, unsafe creates, and multi-step operations", () => {
  expect(() => generate(app, { ...spec, name: "X; alert()" })).toThrow();
  expect(() =>
    generate(app, { ...spec, fields: { name: { transform: "x => x" } } }),
  ).toThrow();
  expect(() => generate(app, { ...spec, fields: { typo: {} } })).toThrow(
    "Unknown field",
  );
  const blueprint = structuredClone(app);
  const op = blueprint.operations.find((op) => op.name === "create")!;
  delete op.onCreateIfExists;
  expect(generate(blueprint, spec).code).toContain(
    "Create did not return AppId",
  );
  op.onCreateIfExists = { sameInput: "kept" };
  expect(() => generate(blueprint, spec)).toThrow("existing resource");
  op.steps.push(op.steps[0]!);
  expect(() => generate(blueprint, spec)).toThrow("single create");
});

it("checks without writing and leaves hand-written modules alone", async () => {
  const dir = mkdtempSync(join(tmpdir(), "generate-"));
  try {
    const file = join(
      dir,
      "packages/cloudflare/src/resources/flagship/flagship-app.resource.json",
    );
    const blueprint = join(dir, installed, "flagship/app.json");
    for (const [path, value] of [
      [file, spec],
      [blueprint, app],
    ] as const) {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, JSON.stringify(value));
    }
    const { target } = await generateFile(dir, file, false);
    expect((await generateFile(dir, file, false)).changed).toBe(false);
    writeFileSync(blueprint, JSON.stringify({ ...app, version: "100.0.0" }));
    expect((await generateFile(dir, file, false)).versionOnly).toBe(true);
    writeFileSync(file, JSON.stringify({ ...spec, deletes: "other data" }));
    expect((await generateFile(dir, file, false)).versionOnly).toBe(false);
    const edited = readFileSync(target, "utf8") + "// manual edit\n";
    writeFileSync(target, edited);
    await expect(generateFile(dir, file, true)).rejects.toThrow("Out of date");
    expect(readFileSync(target, "utf8")).toBe(edited);
    writeFileSync(target, "export {};");
    await expect(generateFile(dir, file, false)).rejects.toThrow(
      "hand-written",
    );
    expect(readFileSync(target, "utf8")).toBe("export {};");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("uses the blueprint's clear request for an optional object sent as a whole", () => {
  const namespace = loadBlueprint(
    join(repo, installed, "ai-search/namespace.json"),
  );
  const { code } = generate(namespace, {
    blueprint: namespace.id,
    level: "untested",
    deletes: "example data",
    fields: {
      description: { default: null },
      public_endpoint_params: { default: null, external: true },
    },
  });
  expect(code).toContain(
    "public_endpoint_params: params.PublicEndpointParams ?? undefined",
  );
  expect(code).toContain(
    "public_endpoint_params: params.PublicEndpointParams ?? null",
  );
  expect(code).toContain("value: v.nullable(v.object(");
  expect(code).not.toContain("TODO");
});

it("uses the assigned key in any position and accepts only an unmatched 404 as absence", () => {
  const list = loadBlueprint(join(repo, installed, "lists/list.json"));
  const input = { blueprint: list.id, deletes: "entries" };
  expect(() => generate(list, input)).toThrow("Specify required");
  const { code } = generate(list, {
    ...input,
    fields: { description: { required: true } },
  });
  expect(code).toMatch(/ListId: \{[^}]*primaryKey: true/);
  expect(code).toContain("ListId: output.id");
  expect(code).toContain(
    "matchError(error, lists.getList) ?? (errorMetadata(error)?.status === 404",
  );
  expect(code).not.toContain("keyRequest(params)");
  expect(code).not.toContain("TODO");
});

it("counts a resource that the read returns after its delete as missing", () => {
  const tunnel = loadBlueprint(join(repo, installed, "tunnels/tunnel.json"));
  const input = {
    blueprint: tunnel.id,
    deletes: "credentials",
    fields: { tunnel_secret: { required: true } },
  };
  for (const deletedWhenSet of [undefined, "deleted_at"]) {
    expect(generate(tunnel, { ...input, deletedWhenSet }).code).toContain(
      "if (!output || output.deleted_at != null) {",
    );
  }
  for (const deletedWhenSet of ["name", "typo"]) {
    expect(() => generate(tunnel, { ...input, deletedWhenSet })).toThrow(
      `${deletedWhenSet} is not an output that the read returns`,
    );
  }
});

it("preflights the whole named key, protects recovery and omits an absent update", () => {
  const b = structuredClone(app);
  b.operations = b.operations.filter((op) => op.name !== "update");
  delete b.operations.find((op) => op.name === "create")!.onCreateIfExists;
  const id = b.fields.find((f) => f.name === "id")!;
  id.role = "input";
  b.calls
    .find((c) => c.clientFunction === "createApp")!
    .sends.push({ field: "id", path: "id" });
  const { code } = generate(b, spec);
  expect(code).toContain("requireCreateResult: true");
  expect(
    code.indexOf("await flagship.getApp(keyRequest(params))"),
  ).toBeGreaterThan(0);
  expect(code.indexOf("Refusing to take over")).toBeLessThan(
    code.indexOf("await flagship.createApp("),
  );
  expect(code).toMatch(/AppName: \{[^}]*immutable: true/);
  expect(code).not.toMatch(/update: async|updateRequest|TODO/);
});

it("uses a replacement update's omission rule without assuming it for patches", () => {
  const b = structuredClone(app);
  const field = b.fields.find((f) => f.name === "name")!;
  delete field.requiredBy;
  const call = b.calls.find((c) => c.clientFunction === "updateApp")!;
  call.onOmittedFields = "kept";
  expect(() => generate(b, spec)).toThrow("Specify required");
  expect(() =>
    generate(b, { ...spec, fields: { name: { clearByOmission: true } } }),
  ).toThrow("Invalid clear");
  call.onOmittedFields = "removed";
  expect(generate(b, spec).code).toContain("AppName?: string");
});

it("generates the installed schedule with typed targets and explicit transport omissions", () => {
  const b = loadBlueprint(
    join(
      repo,
      "packages/aws/node_modules/@notation/blueprints-aws-scheduler/schedule.json",
    ),
  );
  const input = {
    blueprint: b.id,
    deletes: false,
    omitRequests: ["ClientToken"],
    fields: Object.fromEntries(
      b.fields
        .filter(
          (f) => f.references || f.fields?.some((child) => child.references),
        )
        .map((f) => [f.name, { external: true }]),
    ),
  };
  const { code } = generate(b, input);
  expect(code).toContain("eventBridgeScheduler.getSchedule(keyRequest(key))");
  expect(code).toContain("eventBridgeScheduler.updateSchedule(");
  expect(code).toContain('default: "ENABLED"');
  expect(code).not.toMatch(/TODO|ClientToken/);
  expect(() => generate(b, { ...input, omitRequests: ["Name"] })).toThrow(
    "Unknown request omission",
  );
});

it("keeps alternatives explicit and refuses known upserts", () => {
  const b = structuredClone(app);
  const step = b.operations.find((op) => op.name === "update")!.steps[0]!;
  step.oneOfCalls.push("other");
  expect(() => generate(b, spec)).toThrow("single update");
  expect(
    generate(b, { ...spec, updateCall: step.oneOfCalls[0] }).code,
  ).toContain("flagship.updateApp(");
  const upsert = loadBlueprint(
    join(repo, installed, "custom-pages/account-page.json"),
  );
  expect(() =>
    generate(upsert, { blueprint: upsert.id, deletes: false }),
  ).toThrow("upsert");
});

it("requires evidence for an ambiguous assigned key and rejects known adoption even with evidence", () => {
  const stream = loadBlueprint(join(repo, installed, "k2/stream.json"));
  expect(() =>
    generate(stream, { blueprint: stream.id, deletes: "records" }),
  ).toThrow("newKeyEvidence");
  const b = structuredClone(app);
  const create = b.operations.find((op) => op.name === "create")!;
  delete create.onCreateIfExists;
  b.identity.lookups![0]!.unique = true;
  const decision = {
    ...spec,
    newKeyEvidence: "The example API rejects duplicate names.",
  };
  expect(() => generate(b, spec)).toThrow("newKeyEvidence");
  expect(generate(b, decision).code).toContain("AppId: output.id");
  create.onCreateIfExists = { sameInput: "kept" };
  expect(() => generate(b, decision)).toThrow("adopt");
});

it("unwraps an answer that lists result_info without members, as the client does", () => {
  const set = loadBlueprint(
    join(repo, installed, "vulnerability-scanner/credential-set.json"),
  );
  const call = "/accounts/{account_id}/vuln_scanner/credential_sets";
  const { code } = generate(set, {
    blueprint: set.id,
    deletes: "credentials",
    updateCall: `PATCH ${call}/{credential_set_id}`,
  });
  expect(code).toContain("CredentialSetId: output.id");
  expect(code).toContain("CredentialSetName: output.name");
});

it("leaves out a field that only the update sends, if the blueprint or the decisions allow it", () => {
  const b = structuredClone(app);
  const call = b.calls.find((c) => c.clientFunction === "updateApp")!;
  call.sends.push({ path: "paused", field: "paused" });
  const name = b.fields.find((f) => f.name === "name")!;
  const paused = { ...structuredClone(name), name: "paused" };
  paused.updatedBy = [call.name];
  delete paused.requiredBy;
  b.fields.push(paused);
  const omitted = { ...spec, omitRequests: ["paused"] };

  delete call.onOmittedFields;
  expect(() => generate(b, spec)).toThrow("add paused to omitRequests");
  expect(generate(b, omitted).code).not.toMatch(/paused/i);
  call.onOmittedFields = "kept";
  expect(generate(b, spec).code).not.toMatch(/paused/i);
  call.onOmittedFields = "removed";
  expect(() => generate(b, omitted)).toThrow("paused cannot be set on create");
  delete call.onOmittedFields;
  paused.requiredBy = [{ call: call.name }];
  expect(() => generate(b, omitted)).toThrow("paused cannot be set on create");
});

it("makes the call that the decisions choose for each operation", () => {
  const b = loadBlueprint(join(repo, installed, "access/group.json"));
  const decision = {
    blueprint: b.id,
    deletes: false,
    fields: {
      ...Object.fromEntries(
        ["include", "exclude", "require"].map((name) => [
          name,
          { required: true, external: true },
        ]),
      ),
      is_default: { writeOnly: true, required: true },
    },
  };
  expect(() => generate(b, decision)).toThrow(
    "Expected a single create call. Set createCall to POST /accounts/",
  );
  const path = (scope: string) => `/${scope}s/{${scope}_id}/access/groups`;
  const calls = (scope: string) => ({
    createCall: `POST ${path(scope)}`,
    readCall: `GET ${path(scope)}/{group_id}`,
    updateCall: `PUT ${path(scope)}/{group_id}`,
    deleteCall: `DELETE ${path(scope)}/{group_id}`,
  });
  const { params } = generate(b, { ...decision, ...calls("account") }).plan;
  expect(params.filter((param) => param.role).map(({ path }) => path)).toEqual([
    "account_id",
    "id",
  ]);
  expect(() => generate(b, { ...decision, ...calls("zone") })).toThrow(
    "does not address the full key",
  );
});

const awsInstalled = "packages/aws/node_modules/@notation/blueprints-aws-";
const scheduleGroup = loadBlueprint(
  join(repo, `${awsInstalled}scheduler/schedule-group.json`),
);
const groupSpec = {
  blueprint: scheduleGroup.id,
  deletes: "schedules",
  omitRequests: ["ClientToken"],
};

it("keeps the folder and type names that a service already has", () => {
  const names = { folder: "event-bridge", type: "eventBridge" };
  expect(serviceNames("aws", "eventbridge")).toEqual(names);
  expect(serviceNames("aws", "ecr")).toEqual({ folder: "ecr", type: "ecr" });
  // API Gateway v2 has the folder api-gateway. Cloudflare has no such service.
  expect(serviceNames("aws", "api-gateway")).toEqual({
    folder: "api-gateway-rest",
    type: "apiGatewayRest",
  });
  expect(() => serviceNames("aws", "event-bridge")).toThrow("aws/eventbridge");
  expect(serviceNames("cloudflare", "api-gateway").folder).toBe("api-gateway");
});

it("gives an optional service its own client and subpath", () => {
  const config = loadBlueprint(
    join(repo, `${awsInstalled}codedeploy/deployment-config.json`),
  );
  const decision = { blueprint: config.id, deletes: false };
  const module = '"@notation/blueprints-aws-codedeploy/deployment-config"';
  const { code: included } = generate(config, decision);
  expect(included).toContain('provider: "@notation/aws/resources"');
  expect(included).toContain('from "src/resources/utils/aws-clients"');
  expect(included).toContain(`import { values } from ${module}`);

  const { code } = generate(config, decision, undefined, true);
  expect(code).toContain('provider: "@notation/aws/resources/codedeploy"');
  expect(code).toContain('from "src/resources/codedeploy/client"');
  expect(code).toContain(
    `const values = (await optionalPackage("codedeploy", () => import(${module}))).values`,
  );
  // A static import of a value would fail before the error that says what to
  // install.
  expect(code).not.toContain("import { values }");
  expect(code).not.toContain("utils/aws-clients");
});

it("imports the values of a blueprint named index from its own module", () => {
  // `/index` is the root of the package. Q Business has such a blueprint.
  const index = {
    ...loadBlueprint(
      join(repo, `${awsInstalled}codedeploy/deployment-config.json`),
    ),
    id: "aws/codedeploy/index",
  };
  const decision = { blueprint: index.id, deletes: false };
  const { code } = generate(index, decision, undefined, true);
  expect(code).toContain(
    'import("@notation/blueprints-aws-codedeploy/search-index")',
  );
});

it("takes the kind of an AWS service from the manifest of its package", () => {
  const aws = join(repo, "packages/aws");
  expect(isOptionalService(aws, "aws", "codedeploy")).toBe(true);
  expect(isOptionalService(aws, "aws", "sns")).toBe(false);
  expect(() => isOptionalService(aws, "aws", "no-such")).toThrow(
    "pok aws add no-such",
  );
});

it("names an AWS client as its Blueprints package does", () => {
  const name = (service: string) => awsClientClass({ service });
  expect(name("Elastic Load Balancing v2")).toBe("ElasticLoadBalancingV2");
  expect(name("Secrets Manager")).toBe("SecretsManager");
  expect(name("SESv2")).toBe("SESv2");
});

it("changes AWS tags with the separate calls of the blueprint", () => {
  const { code } = generate(scheduleGroup, groupSpec);
  expect(code).toContain("Tags?: Record<string, string>");
  expect(code).toContain('Tags: tagList(params.Tags, "Key", "Value")');
  // The key is the name, so the read gives the ARN that the tag calls take.
  expect(code).toContain('tagTarget(output.Arn, "Arn")');
  expect(code).toContain("untagResource({ ResourceArn: target");
  expect(code).not.toContain("updateRequest");
  expect(
    generate(scheduleGroup, { ...groupSpec, tags: false }).code,
  ).not.toContain("Tags");
});

it("finds tag calls in another blueprint of the service, and their target", () => {
  const calls = ["TagResource", "UntagResource", "ListTagsForResource"];
  const group = structuredClone(scheduleGroup);
  const tagging = structuredClone(scheduleGroup);
  tagging.id = "aws/scheduler/tags";
  group.calls = group.calls.filter((call) => !calls.includes(call.name));
  for (const op of group.operations) {
    op.steps = op.steps.filter(
      (step) => !calls.includes(step.oneOfCalls[0]!),
    ) as typeof op.steps;
  }
  group.operations = group.operations.filter((op) => op.steps.length);
  const field = group.fields.find((field) => field.name === "Tags")!;
  field.updatedBy = [
    { blueprintId: tagging.id, call: "TagResource" },
    { blueprintId: tagging.id, call: "UntagResource" },
  ];
  const related = new Map([[tagging.id, tagging]]);

  expect(() => generate(group, groupSpec)).toThrow("how to update Tags");
  expect(generate(group, groupSpec, related).code).toContain(
    'tagTarget(output.Arn, "Arn")',
  );

  // Another ARN could belong to something else.
  const arn = group.fields.find((field) => field.name === "Arn")!;
  arn.name = "RoleArn";
  for (const call of group.calls) {
    for (const entry of [...call.sends, ...call.returns]) {
      if ("field" in entry && entry.field === "Arn") entry.field = "RoleArn";
    }
  }
  expect(() => generate(group, groupSpec, related)).toThrow(
    "Set tags.resource",
  );
});

it("sets the tags again after an update that might remove them", () => {
  const b = loadBlueprint(
    join(
      repo,
      "packages/aws/node_modules/@notation/blueprints-aws-cloudwatch/alarm-mute-rule.json",
    ),
  );
  const tags = loadBlueprint(
    join(
      repo,
      "packages/aws/node_modules/@notation/blueprints-aws-cloudwatch/tags.json",
    ),
  );
  const related = new Map([[tags.id, tags]]);
  const evidence = "The name is the whole key.";
  const fields = Object.fromEntries(
    b.fields
      .filter((field) => field.updatedBy?.includes("PutAlarmMuteRule"))
      .map((field) => [field.name, { required: true }]),
  );
  const spec = {
    blueprint: b.id,
    deletes: false,
    acceptCreateRace: { createEvidence: evidence, readEvidence: evidence },
    fields: { ...fields, MuteTargets: { required: true, external: true } },
  };
  const returnsEarly = 'if (!("Tags" in patch)) return;';
  const { code } = generate(b, spec, related);
  const update = code.split("    update: async")[1]!;
  expect(update.indexOf("putAlarmMuteRule(")).toBeLessThan(
    update.indexOf("await readTags(target)"),
  );
  expect(code).not.toContain(returnsEarly);
  // Without tags in the config, the update would remove the tags of others.
  const tagsParam = (text: string) => /\bTags: \{[^]+?\n    \}/.exec(text)![0];
  expect(tagsParam(code)).toContain('presence: "required"');
  expect(code.replace(/\s+\*?\s*/g, " ")).toContain(
    "Each update removes the tags that aren't in the config",
  );
  // Deploy can't restore tags that it doesn't manage.
  expect(() => generate(b, { ...spec, tags: false }, related)).toThrow(
    "Cannot tell whether an update without Tags clears it",
  );

  const put = b.calls.find((call) => call.name === "PutAlarmMuteRule")!;
  put.onOmittedFields = "kept";
  expect(generate(b, spec, related).code).toContain(returnsEarly);
});

it("doesn't take a resource for missing if its tags can't be found", () => {
  const { code } = generate(scheduleGroup, groupSpec);
  const readTags = /const readTags = [^]+?\n};/.exec(code)![0];
  expect(readTags).toContain("throw mapToStandardError(error, { known })");
  expect(readTags).not.toContain("ResourceNotFoundError");
});

it("refuses tags that would replace the resource when they change", () => {
  const b = structuredClone(scheduleGroup);
  const calls = ["TagResource", "UntagResource", "ListTagsForResource"];
  b.calls = b.calls.filter((call) => !calls.includes(call.name));
  b.operations = b.operations.filter((op) => op.name !== "update");
  for (const op of b.operations) {
    op.steps = op.steps.filter(
      (step) => !calls.includes(step.oneOfCalls[0]!),
    ) as typeof op.steps;
  }
  const field = b.fields.find((field) => field.name === "Tags")!;
  delete field.updatedBy;
  expect(() => generate(b, groupSpec)).toThrow("Set tags to false");
  expect(generate(b, { ...groupSpec, tags: false }).code).not.toContain("Tags");
  field.createOnly = true;
  expect(generate(b, groupSpec).code).toContain("Tags");
});

describe("tags of an AWS resource whose read returns no ARN", () => {
  const load = (service: string, name: string, file: string) => {
    const dir = join(repo, `${awsInstalled}${service}`);
    const related = new Map(
      globSync("*.json", { cwd: dir })
        .filter((entry) => entry !== "package.json")
        .map((entry) => loadBlueprint(join(dir, entry)))
        .map((entry) => [entry.id, entry]),
    );
    const { tags: _, ...decisions } = JSON.parse(
      readFileSync(
        join(repo, `packages/aws/src/resources/${service}/${file}`),
        "utf8",
      ),
    );
    return (
      tags?: { resource?: string; arn?: string; arnEvidence?: string } | false,
      others = related,
    ) => {
      const blueprint = related.get(`aws/${service}/${name}`)!;
      return generate(blueprint, { ...decisions, tags }, others, true).code;
    };
  };
  const workflow = load("glue", "workflow", "glue-workflow.resource.json");
  const arnEvidence = "The Service Authorization Reference lists it.";
  const arn = "arn:{partition}:glue:{region}:{account}:workflow/{Name}";

  it("takes the form of the ARN, with evidence", () => {
    expect(() => workflow()).toThrow(
      `set tags.arn to its form, such as ${arn}`,
    );
    expect(() => workflow({ arn })).toThrow("needs tags.arnEvidence");
    expect(() => workflow({ arnEvidence })).toThrow("needs tags.arn for");
    const code = workflow({ arn, arnEvidence });
    expect(code).toContain(
      `const target = await resourceArn("${arn}", { Name: key.Name })`,
    );
    expect(code).toContain("TagsToRemove: keys");
    expect(code).toContain("TagsToAdd: tags");
    // A name that the ARN can't contain is refused before the create.
    const create = code.split("    create: async")[1]!;
    expect(create.indexOf("checkArnParts({ Name: params.Name })")).toBeLessThan(
      create.indexOf("createWorkflow("),
    );
    expect(create).toContain("checkArnParts(");
  });

  it("keeps the tags of others until the config has tags", () => {
    const code = workflow({ arn, arnEvidence });
    const tags = /\bTags: \{[^]+?\n  \}/.exec(code)![0];
    expect(tags).not.toContain("default:");
    expect(code.replace(/\s+\*?\s*/g, " ")).toContain(
      "It then removes all tags that aren't in the config",
    );
  });

  it("refuses an ARN that could be that of something else", () => {
    for (const other of [
      "arn:aws:glue:{region}:{account}:workflow/{Name}",
      "arn:{partition}:glue:eu-west-1:{account}:workflow/{Name}",
      "arn:{partition}:glue:{region}:123456789012:workflow/{Name}",
      "arn:{partition}:glue:{region}::workflow/{Name}",
      "arn:{partition}:glue:{region}:{account}:workflow/x{Name}",
      "arn:{partition}:glue:{region}:{account}:workflow/*",
      "{Name}",
    ]) {
      expect(() => workflow({ arn: other, arnEvidence })).toThrow(
        "needs a tags.arn such as",
      );
    }
    for (const path of [
      "workflow",
      "workflow/{Name}/{Name}",
      "{Role}/{Name}",
    ]) {
      const other = arn.replace("workflow/{Name}", path);
      expect(() => workflow({ arn: other, arnEvidence })).toThrow(
        "needs each field of the key once",
      );
    }
    for (const other of [
      arn.replace("workflow/", "job/"),
      arn.replace(":glue:", ":glu:"),
      arn.replace("{region}", ""),
    ]) {
      expect(() => workflow({ arn: other, arnEvidence })).toThrow(
        `has another ARN for TagResource in the blueprint, which is ${arn}`,
      );
    }
    // A catalog of another account can have a database of the same name.
    const database = load("glue", "database", "glue-database.resource.json");
    expect(() =>
      database({ arn: arn.replace("workflow", "database"), arnEvidence }),
    ).toThrow("The key is CatalogId and Name, so check CatalogId");
  });

  it("refuses the ARN of another blueprint", () => {
    const tagging = loadBlueprint(
      join(repo, `${awsInstalled}glue/resource-tags.json`),
    );
    // The blueprints then don't have the ARN of a workflow.
    for (const call of tagging.calls) {
      for (const entry of call.sends) {
        if (!("template" in entry) || !entry.template) continue;
        entry.template = entry.template.filter(
          (form) => form.blueprintId !== "aws/glue/workflow",
        ) as typeof entry.template;
      }
    }
    const task = (arn: string) =>
      workflow({ arn, arnEvidence }, new Map([[tagging.id, tagging]]));
    expect(task(arn.replace("workflow", "unknown"))).toContain("resourceArn(");
    expect(() => task(arn.replace("workflow", "job"))).toThrow(
      "has the ARN of aws/glue/job in tags.arn",
    );
  });

  it("refuses to build an ARN that the read returns", () => {
    expect(() =>
      generate(scheduleGroup, {
        ...groupSpec,
        tags: {
          arn: "arn:{partition}:scheduler:{region}:{account}:schedule-group/{Name}",
          arnEvidence,
        },
      }),
    ).toThrow("needs no tags.arn, because the read returns Arn");
  });

  it("sends the name and the ARN to a service that takes both", () => {
    const code = load(
      "lightsail",
      "bucket",
      "lightsail-bucket.resource.json",
    )();
    expect(code).toContain('const targetArn = tagTarget(output.arn, "arn")');
    expect(
      code.match(/resourceName: target, resourceArn: targetArn/g),
    ).toHaveLength(2);
    // Its name is that of the load balancer, which has tags of its own.
    const certificate = load(
      "lightsail",
      "load-balancer-tls-certificate",
      "lightsail-load-balancer-tls-certificate.resource.json",
    );
    expect(() => certificate()).toThrow("Set tags to false");
  });
});

it("prefers the tags of the resource to those of something that it makes", () => {
  const b = structuredClone(scheduleGroup);
  const tags = b.fields.find((field) => field.name === "Tags")!;
  b.fields.unshift({ ...structuredClone(tags), name: "ChildTags" });
  expect(generate(b, groupSpec).code).toContain("tagList(params.Tags,");
});

it("refuses a second member of an object that takes exactly one", () => {
  const b = structuredClone(scheduleGroup);
  const name = b.fields.find((field) => field.name === "Name")!;
  const { requiredBy: _, ...member } = structuredClone(name);
  b.fields.push({
    ...member,
    name: "Source",
    type: "object",
    exactlyOneMember: { claims: {} as never },
    fields: [
      { ...member, name: "A" },
      { ...member, name: "B" },
    ],
  });
  b.calls
    .find((call) => call.name === "CreateScheduleGroup")!
    .sends.push({ path: "Source", field: "Source" });
  const { code } = generate(b, groupSpec);
  expect(code).toContain("v.union([");
  expect(code.match(/v\.strictObject/g)).toHaveLength(2);
});

it("refuses bytes unless the decisions say that they are text", () => {
  const b = structuredClone(scheduleGroup);
  b.fields.find((field) => field.name === "Name")!.type = "binary";
  expect(() => generate(b, groupSpec)).toThrow("set text");
  const { code } = generate(b, {
    ...groupSpec,
    fields: { Name: { text: true } },
  });
  expect(code).toContain("utf8Bytes(params.Name)");
  expect(code).not.toContain("TODO");
});

it("finds an AWS resource by its key in the pages of a list", () => {
  const b = structuredClone(scheduleGroup);
  const read = b.operations.find((op) => op.name === "read")!;
  read.steps[0]!.oneOfCalls = ["ListScheduleGroups"];
  const list = b.calls.find((call) => call.name === "ListScheduleGroups")!;
  const spec = { ...groupSpec, omitRequests: ["ClientToken", "NamePrefix"] };

  // A request can have the key as the only entry of a list.
  list.sends.push({ path: "Names[]", field: "Name" });
  const { code } = generate(b, spec);
  expect(code).toContain("Names: [key.Name]");
  expect(code).toContain("NextToken: token");
  expect(code).toContain("next: page.NextToken");
  expect(code).toContain("(entry) => [entry.Name], [key.Name]");
  // An empty list is no error, so the create has to look at the result.
  expect(code).toContain("const existing = await readOutput(params)");

  const { returns } = list;
  list.returns = returns.filter((entry) => entry.path !== "NextToken");
  expect(() => generate(b, spec)).toThrow("every page of ListScheduleGroups");
  list.returns = returns.filter((entry) => !entry.path.endsWith("].Name"));
  expect(() => generate(b, spec)).toThrow("entries of the read lack Name");
});

it("finds an AWS resource in one of the lists that a read returns", () => {
  const alarm = loadBlueprint(
    join(
      repo,
      "packages/aws/node_modules/@notation/blueprints-aws-cloudwatch/alarm.json",
    ),
  );
  const evidence = "The name is the whole key.";
  const spec = {
    blueprint: alarm.id,
    name: "CloudWatchMetricAlarm",
    deletes: false,
    createCall: "PutMetricAlarm",
    updateCalls: ["PutMetricAlarm"],
    acceptCreateRace: { createEvidence: evidence, readEvidence: evidence },
    tags: false,
    omitRequests: [
      "AlarmNamePrefix",
      "ChildrenOfAlarmName",
      "ParentsOfAlarmName",
      "StateValue",
      "ActionPrefix",
    ],
  };
  expect(() => generate(alarm, spec)).toThrow(/MetricAlarms, .+ Set readList/);
  expect(() => generate(alarm, { ...spec, readList: "Alarms" })).toThrow(
    "Set readList",
  );
  expect(() =>
    generate(scheduleGroup, { ...groupSpec, readList: "ScheduleGroups" }),
  ).toThrow("no separate lists");

  const { code } = generate(alarm, { ...spec, readList: "MetricAlarms" });
  expect(code).toContain("{ entries: page.MetricAlarms,");
  // Put would overwrite another kind of alarm, so the read asks for all kinds.
  expect(code).toMatch(/AlarmTypes: \[("\w+" as const(, )?){3}\]/);
  for (const kind of ["CompositeAlarms", "LogAlarms"]) {
    expect(code).toContain(
      `...(page.${kind} ?? []).map((entry) => [entry.AlarmName])`,
    );
  }
  expect(code).toMatch(
    /update: async [^]*?await readOutput\(key\)[^]*?putMetricAlarm\(update/,
  );
  expect(code.split("deleteAlarms(")[0]!.slice(-140)).toContain(
    "await readOutput(key);",
  );
  // The client's type needs one of several fields.
  expect(code).toMatch(/\}\)? as PutMetricAlarmInput\);/);
});

it("leaves out the new name of a rename that the AWS client's type requires", () => {
  const cluster = loadBlueprint(
    join(repo, `${awsInstalled}redshift/cluster.json`),
  );
  const spec = JSON.parse(
    readFileSync(
      join(
        repo,
        "packages/aws/src/resources/redshift/redshift-cluster.resource.json",
      ),
      "utf8",
    ),
  );
  const { code } = generate(cluster, spec);
  expect(code).not.toContain("NewClusterIdentifier");
  expect(code).toMatch(/\}\)? as ModifyClusterInput\);/);
  // The other requests have every argument that their types require.
  expect(code).not.toContain("as CreateClusterInput");
  expect(code).not.toContain("as ModifyClusterIamRolesInput");
});

it("gives AWS JSON inside an object a type that the client accepts", () => {
  const b = structuredClone(scheduleGroup);
  const name = b.fields.find((field) => field.name === "Name")!;
  const { requiredBy: _, ...rest } = structuredClone(name);
  const member = (name: string, type: string) => ({ ...rest, name, type });
  const fields = [
    member("Details", "json"),
    member("Steps", "list<json>"),
    member("Hours", "map<string, json>"),
    member("Color", "string"),
  ];
  b.fields.push({ ...member("Hook", "object"), fields } as typeof name);
  const create = b.calls.find((call) => call.name === "CreateScheduleGroup")!;
  create.sends.push({ path: "Hook", field: "Hook" });
  const evidence = "The guide says that it can be any JSON.";
  const choose = (documents: object, omitFields: string[] = []) =>
    generate(b, { ...groupSpec, documents, omitFields }).code;

  // The client would drop a mistyped member of a shape that it knows.
  expect(() => choose({})).toThrow(
    "doesn't give the shape of Hook.Details. To leave out what the resource can't manage, add Hook.Details, Hook.Steps, Hook.Hours to omitFields. If the service accepts any JSON in Hook.Details, Hook.Steps, Hook.Hours, set documents",
  );
  const all = {
    "Hook.Details": evidence,
    "Hook.Steps": evidence,
    "Hook.Hours": evidence,
  };
  const code = choose(all);
  expect(code).toContain("Details: v.optional(v.any())");
  expect(code).toContain("Steps: v.optional(v.array(v.any()))");
  expect(code).toContain("Hours: v.optional(v.record(v.string(), v.any()))");
  expect(code).not.toContain("v.unknown()");
  const some = choose({ "Hook.Details": evidence }, [
    "Hook.Steps",
    "Hook.Hours",
  ]);
  expect(some).toContain("doesn't support Steps");
  expect(some).not.toContain("Steps: v.optional");

  expect(() => choose(all, ["Hook.Steps"])).toThrow("Remove Hook.Steps");
  expect(() => choose({ ...all, "Hook.Color": evidence })).toThrow(
    "Remove Hook.Color from documents",
  );
});

it("asks about a top-level AWS field whose JSON has no known shape", () => {
  const b = structuredClone(scheduleGroup);
  const name = b.fields.find((field) => field.name === "Name")!;
  const { requiredBy: _, ...rest } = structuredClone(name);
  b.fields.push({ ...rest, name: "Filters", type: "map<string, json>" });
  const create = b.calls.find((call) => call.name === "CreateScheduleGroup")!;
  create.sends.push({ path: "Filters", field: "Filters" });
  expect(() => generate(b, groupSpec)).toThrow("any JSON in Filters");
  const documents = { Filters: "The guide says that it can be any JSON." };
  expect(generate(b, { ...groupSpec, documents }).code).toContain(
    "Filters?: Record<string, any>;",
  );
});

it("asks an AWS read for the parts that it leaves out by default", () => {
  const b = structuredClone(scheduleGroup);
  const read = b.calls.find((call) => call.name === "GetScheduleGroup")!;
  const values = ["SETTINGS", "TAGS"];
  read.sends.push(
    { path: "include", type: "list<enum>", values } as never,
    { path: "IncludeTags", type: "boolean" } as never,
    { path: "IncludeDeleted", type: "boolean" } as never,
  );
  expect(() => generate(b, groupSpec)).toThrow("request field IncludeDeleted");
  const omitRequests = ["ClientToken", "IncludeDeleted"];
  const { code } = generate(b, { ...groupSpec, omitRequests });
  expect(code).toMatch(
    /readRequest = [^;]+include: \["SETTINGS" as const, "TAGS" as const\], IncludeTags: true/,
  );
  expect(code).not.toMatch(/deleteRequest = [^;]+include/);
  expect(() =>
    generate(b, { ...groupSpec, omitRequests: [...omitRequests, "include"] }),
  ).toThrow("Remove include from omitRequests");
});

it("doesn't ask an AWS read for a value that deploy doesn't compare", () => {
  const b = structuredClone(scheduleGroup);
  const name = b.fields.find((field) => field.name === "Name")!;
  const { requiredBy: _, ...rest } = structuredClone(name);
  const call = (name: string) => b.calls.find((call) => call.name === name)!;
  call("CreateScheduleGroup").sends.push({ path: "Value", field: "Value" });
  call("GetScheduleGroup").returns.push({ path: "Value", field: "Value" });
  const option = { path: "IncludeValue", type: "boolean" };
  call("GetScheduleGroup").sends.push(option as never);
  for (const field of [{ sensitive: true as const }, { createOnly: true }]) {
    b.fields = b.fields.filter((field) => field.name !== "Value");
    b.fields.push({ ...rest, name: "Value", ...field } as typeof name);
    expect(() => generate(b, groupSpec)).toThrow("request field IncludeValue");
    const omitRequests = ["ClientToken", "IncludeValue"];
    const { code } = generate(b, { ...groupSpec, omitRequests });
    expect(code).not.toContain("IncludeValue");
  }
});

it("takes an AWS resource in a deleted state for missing", () => {
  const b = structuredClone(scheduleGroup);
  const state = b.fields.find((field) => field.name === "State")!;
  state.values = ["ACTIVE", "DELETED"];
  expect(() => generate(b, groupSpec)).toThrow("Set deletedStates");
  const chosen = { ...groupSpec, deletedStates: { State: ["DELETED"] } };
  const deleted = '["DELETED"].includes(String(output.State))';
  expect(generate(b, chosen).code).toContain(deleted);

  const remove = b.operations.find((op) => op.name === "delete")!;
  remove.steps[0]!.poll = {
    call: "GetScheduleGroup",
    field: "State",
    succeedsWhen: ["DELETED"],
  };
  expect(generate(b, groupSpec).code).toContain(deleted);

  // A call before the delete can wait for the resource to stop.
  state.values = ["ACTIVE", "STOPPED"];
  const { poll } = remove.steps[0]!;
  poll!.succeedsWhen = ["STOPPED"];
  expect(() => generate(b, groupSpec)).toThrow(
    "The state STOPPED might not mean that the resource is gone",
  );
  delete remove.steps[0]!.poll;
  b.calls.push({
    ...structuredClone(
      b.calls.find((call) => call.name === "DeleteScheduleGroup")!,
    ),
    name: "StopGroup",
  });
  remove.steps.unshift({ oneOfCalls: ["StopGroup"], when: "it runs", poll });
  const stopped = {
    ...groupSpec,
    deleteCall: "DeleteScheduleGroup",
    waitForDelete: true,
  };
  expect(generate(b, stopped).code).not.toContain("STOPPED");
});

it("reads the state inside an object that the read returns whole", () => {
  const b = structuredClone(scheduleGroup);
  const state = b.fields.find((field) => field.name === "State")!;
  const values = ["ACTIVE", "CREATING", "DELETED"];
  Object.assign(state, {
    type: "object",
    values: undefined,
    fields: [{ ...structuredClone(state), name: "Code", values }],
  });
  expect(() => generate(b, groupSpec)).toThrow(
    "Set deletedStates to the values of State.Code",
  );
  const poll = { call: "GetScheduleGroup", field: "State.Code" };
  const step = (name: string) =>
    b.operations.find((op) => op.name === name)!.steps[0]!;
  step("create").poll = { ...poll, succeedsWhen: ["ACTIVE"] } as never;
  step("delete").poll = { ...poll, succeedsWhen: ["DELETED"] } as never;
  const { code } = generate(b, groupSpec);
  expect(code).toContain('["DELETED"].includes(String(output.State?.Code))');
  expect(code).toMatch(
    /checkState\([^,]+, output\.State\?\.Code, \{"changing":\["CREATING"\]/,
  );

  // The state of a part doesn't say whether the resource exists.
  const part = JSON.parse(
    JSON.stringify(b).replaceAll('"State.Code"', '"Encryption.State"'),
  ) as typeof b;
  delete part.operations.find((op) => op.name === "create")!.steps[0]!.poll;
  delete part.operations.find((op) => op.name === "delete")!.steps[0]!.poll;
  const whole = part.fields.find((field) => field.name === "State")!;
  whole.name = "Encryption";
  whole.fields![0]!.name = "State";
  for (const call of part.calls) {
    for (const entry of call.returns) {
      if ("field" in entry && entry.field === "State")
        entry.field = "Encryption";
    }
  }
  expect(
    generate(part, { ...groupSpec, waitForDelete: true }).code,
  ).not.toContain("DELETED");
});

describe("a create that answers with a list", () => {
  const trustStore = loadBlueprint(
    join(repo, `${awsInstalled}elastic-load-balancing-v2/trust-store.json`),
  );
  const spec = {
    blueprint: trustStore.id,
    deletes: false,
    tags: false,
    omitRequests: ["Names"],
    fields: {
      CaCertificatesBundleS3Bucket: { external: true, writeOnly: true },
      CaCertificatesBundleS3Key: { writeOnly: true },
      CaCertificatesBundleS3ObjectVersion: { required: true, writeOnly: true },
    },
  };
  const newKeyEvidence = "A second create with the name is refused.";

  it("takes the key only from an answer with one entry", () => {
    const { code } = generate(trustStore, { ...spec, newKeyEvidence });
    const body = /const created = [^]+?return \{ TrustStoreArn: [^}]+\};/;
    const create = new Function("output", body.exec(code)![0]);
    const answer = (...arns: unknown[]) => ({
      TrustStores: arns.map((TrustStoreArn) => ({ TrustStoreArn })),
    });
    expect(create(answer("a"))).toEqual({ TrustStoreArn: "a" });
    expect(() => create(answer("a", "b"))).toThrow(
      "Create returned [a, b] instead of one TrustStoreArn",
    );
    for (const empty of [{}, answer(), answer(undefined), answer("")]) {
      expect(() => create(empty)).toThrow("Create returned [] instead of one");
    }
  });

  it("asks for evidence that the create makes one resource", () => {
    const b = structuredClone(trustStore);
    const create = b.operations.find((op) => op.name === "create")!;
    create.onCreateIfExists!.sameInput = "refused";
    expect(() => generate(b, spec)).toThrow(
      "Set newKeyEvidence to the evidence that each request makes exactly one new resource, and that the answer lists only that resource",
    );
    expect(generate(b, { ...spec, newKeyEvidence }).code).toContain(
      "const created =",
    );
  });

  it("asks about the list in the other questions about the new key", () => {
    const one =
      ", that each request makes exactly one, and that the answer lists only that resource";
    const change = (edit: (b: typeof trustStore) => void) => {
      const b = structuredClone(trustStore);
      const create = b.operations.find((op) => op.name === "create")!;
      delete create.onCreateIfExists;
      create.notes = [];
      edit(b);
      return () => generate(b, spec);
    };
    expect(
      change((b) => {
        b.calls.find((call) => call.name === "CreateTrustStore")!.name =
          "AuthorizeTrustStore";
        b.operations.find((op) => op.name === "create")!.steps[0]!.oneOfCalls =
          ["AuthorizeTrustStore"];
      }),
    ).toThrow(`makes a new resource and changes no other one${one}`);
    expect(change(() => {})).toThrow(`returns a fresh key${one}`);
    expect(change((b) => delete b.identity.lookups)).toThrow(
      `it fails or returns a new key${one}`,
    );

    const b = structuredClone(trustStore);
    const create = b.operations.find((op) => op.name === "create")!;
    const copy = b.calls.find((call) => call.name === "CreateTrustStore")!;
    b.calls.push({ ...structuredClone(copy), name: "CopyTrustStore" });
    create.onCreateIfExists = {
      sameInput: "refused",
      differentInput: "refused",
    };
    create.steps = [
      { oneOfCalls: ["CreateTrustStore"], when: "the store is empty" },
      { oneOfCalls: ["CopyTrustStore"], when: "the store is a copy" },
    ];
    expect(() =>
      generate(b, { ...spec, createCall: "CreateTrustStore" }),
    ).toThrow(
      `in several ways. Set newKeyEvidence to the evidence that CreateTrustStore always makes a new resource and changes no other one${one}`,
    );
  });
});

it("finds an AWS resource by a key that the request and the list share", () => {
  const b = structuredClone(scheduleGroup);
  const call = (name: string) => b.calls.find((call) => call.name === name)!;
  const read = b.operations.find((op) => op.name === "read")!;
  read.steps[0]!.oneOfCalls = ["ListScheduleGroups"];
  const list = call("ListScheduleGroups");
  // The key is an account and the name of a group in it.
  const name = b.fields.find((field) => field.name === "Name")!;
  const account = { ...structuredClone(name), name: "Account" };
  delete account.requiredBy;
  b.fields.push(account);
  b.identity.fields = ["Account", "Name"];
  const mapping = { path: "Account", field: "Account" };
  for (const sender of ["CreateScheduleGroup", "DeleteScheduleGroup"]) {
    call(sender).sends.push(mapping);
  }
  list.sends = [mapping, { path: "NextToken", type: "string", text: "" }];
  const token = list.returns.find((entry) => entry.path === "NextToken")!;
  const spec = {
    ...groupSpec,
    tags: false,
    omitRequests: ["ClientToken"],
  };

  // A list of bare names, next to the account that the request has sent.
  list.returns = [mapping, { path: "Names[]", field: "Name" }, token];
  const { code } = generate(b, spec);
  expect(code).toContain("entries: page.Names, next: page.NextToken");
  expect(code).toContain("(entry) => [entry], [key.Name]");

  // The entries have only the name, so the request has to decide the account.
  b.identity.fields = ["Name", "Account"];
  list.returns = [{ path: "Groups[].Name", field: "Name" }, token];
  expect(() => generate(b, spec)).toThrow("entries of the read lack Account");
  account.requiredBy = [{ call: "ListScheduleGroups", claims: {} }] as never;
  expect(generate(b, spec).code).toContain(
    "(entry) => [entry.Name], [key.Name]",
  );

  // Entries without any of the key could be anything that the account has.
  list.returns = [{ path: "Groups[].Arn", field: "Arn" }, token];
  expect(() => generate(b, spec)).toThrow("entries of the read lack");
});

it("sends a fixed value that the decisions give to an AWS call", () => {
  const b = structuredClone(scheduleGroup);
  const call = "DeleteScheduleGroup";
  const remove = b.calls.find(({ name }) => name === call)!;
  const force = { path: "Force", type: "boolean", required: true };
  const modes = { path: "Modes", type: "list<enum>", values: ["ALL"] };
  remove.sends.push(force as never, modes as never);
  const omitRequests = ["ClientToken", "Modes"];
  const send = (path: string, value: unknown, omit = omitRequests) =>
    generate(b, {
      ...groupSpec,
      omitRequests: omit,
      sendValues: [{ call, path, value, evidence: "It stops only schedules." }],
    }).code;
  expect(() => generate(b, { ...groupSpec, omitRequests })).toThrow(
    "DeleteScheduleGroup requires it, so if every resource needs the same value",
  );
  expect(send("Force", true)).toMatch(/deleteRequest = [^;]+Force: true/);
  expect(send("Force", true)).not.toMatch(/readRequest = [^;]+Force/);
  expect(() => send("Force", "yes")).toThrow("isn't of the type boolean");
  expect(() => send("Modes", ["ALL"])).toThrow("from omitRequests");
  expect(() => send("Modes", ["SOME"], ["ClientToken"])).toThrow("one of ALL");
  Object.assign(force, { required: false });
  expect(send("Modes", ["ALL"], ["ClientToken", "Force"])).toContain(
    'Modes: ["ALL" as const]',
  );
  expect(() => send("Name", "default")).toThrow("it sets Name");
  expect(() => send("ClientToken", "a")).toThrow("codegen decides");
  expect(() => send("Color", "red")).toThrow("doesn't take it");

  // A call can take a field of the resource without saying so.
  Object.assign(force, { required: true });
  const create = b.calls.find(({ name }) => name === "CreateScheduleGroup")!;
  const name = b.fields.find((field) => field.name === "Name")!;
  const { requiredBy: _, ...rest } = structuredClone(name);
  b.fields.push({ ...rest, name: "Forced", type: "boolean" } as typeof name);
  create.sends.push({ path: "Force", field: "Forced" });
  expect(() => send("Force", true)).toThrow("it sets Forced of the resource");
  expect(() => generate(b, { ...groupSpec, omitRequests })).toThrow(
    "Force. Only optional fields",
  );
});

it("sends a fixed value in an AWS create only with evidence", () => {
  const b = structuredClone(scheduleGroup);
  const call = "CreateScheduleGroup";
  const create = b.calls.find(({ name }) => name === call)!;
  create.sends = create.sends.filter(({ path }) => !path.startsWith("Tags"));
  create.sends.push({ path: "Overwrite", type: "boolean" } as never);
  const name = b.fields.find((field) => field.name === "Name")!;
  const { requiredBy: _, createOnly: __, ...rest } = structuredClone(name);
  b.fields.push({ ...rest, name: "Size", updatedBy: [call] } as typeof name);
  create.sends.push({ path: "Size", field: "Size" });
  const read = b.calls.find(({ name }) => name === "GetScheduleGroup")!;
  read.returns.push({ path: "Size", field: "Size" });
  b.operations.push({
    ...structuredClone(b.operations.find((op) => op.name === "create")!),
    name: "update",
    steps: [{ oneOfCalls: [call] }],
  } as never);
  const choose = (operation?: string, choice: object = {}) => {
    const evidence = "It changes only this group.";
    const value = { call, operation, path: "Overwrite", value: true, evidence };
    return generate(b, {
      ...groupSpec,
      tags: false,
      omitRequests: ["ClientToken", "Overwrite"],
      fields: { Size: { required: true } },
      sendValues: [value],
      ...choice,
    }).code;
  };
  expect(() => choose()).toThrow(
    "CreateScheduleGroup is the create and the update call. In sendValues, set operation",
  );
  const code = choose("update");
  expect(code).toMatch(/updateRequest = [^;]+Overwrite: true/);
  expect(code).not.toMatch(/createRequest = [^;]+Overwrite/);

  // The blueprint's answer to a taken name is for a request without the value.
  expect(() => choose("create")).toThrow(
    "With Overwrite, CreateScheduleGroup might overwrite or return an existing resource",
  );
  const acceptCreateRace = { createEvidence: "a", readEvidence: "b" };
  expect(choose("create", { acceptCreateRace })).toMatch(
    /createRequest = [^;]+Overwrite: true/,
  );
});

it("sends a new idempotency token if an AWS call requires one", () => {
  const b = structuredClone(scheduleGroup);
  const create = b.calls.find((call) => call.name === "CreateScheduleGroup")!;
  const token = create.sends.find((entry) => entry.path === "ClientToken")!;
  Object.assign(token, { required: true });
  const { code } = generate(b, groupSpec);
  expect(code).toContain("ClientToken: randomUUID()");
  expect(code.match(/randomUUID\(\)/g)).toHaveLength(1);
});

describe("a create that can return the resource with the same unique name", () => {
  const activity = loadBlueprint(
    join(repo, `${awsInstalled}sfn/activity.json`),
  );
  const spec = {
    blueprint: activity.id,
    deletes: false,
    tags: false,
    acceptCreateRace: {
      createEvidence: "CreateActivity is idempotent for the name.",
      readEvidence: "Names have a single form.",
    },
    fields: {
      name: { name: "Title" },
      encryptionConfiguration: { external: true as const },
    },
  };
  const { lookups } = activity.identity;

  it("refuses the create if a list has the name", () => {
    const { acceptCreateRace: _, ...undecided } = spec;
    expect(() => generate(activity, undecided)).toThrow(
      "affects only the resource with the same name, and readEvidence",
    );
    const { code } = generate(activity, spec);
    expect(code).toMatch(
      /listActivities\(\{ nextToken: token \}\)[^]+\(entry\) => \[entry\.name\], \[params\.Title\]/,
    );
    expect(code).toMatch(
      /if \(await findExisting\(params\)\) \{\s+throw new Error\("Refusing to take over an existing \w+ with the same Title\."\);[^]+createActivity\(/,
    );
    expect(code.replace(/\s+\*?\s*/g, " ")).toContain(
      "If someone else creates it between the search and the create, deploy takes it over",
    );
  });

  it("matches every value of a part that the config leaves out", () => {
    const b = structuredClone(activity);
    const list = b.calls.find((call) => call.name === "ListActivities")!;
    b.fields.push({
      ...structuredClone(b.fields.find((field) => field.name === "name")!),
      name: "stage",
      requiredBy: undefined,
    });
    b.calls
      .find((call) => call.name === "CreateActivity")!
      .sends.push({ path: "stage", field: "stage" });
    list.returns.push({ path: "activities[].stage", field: "stage" });
    b.identity.lookups = [{ ...lookups![0]!, fields: ["name", "stage"] }];
    expect(generate(b, spec).code).toContain(
      "[entry.name, params.Stage === undefined ? undefined : entry.stage], [params.Title, params.Stage]",
    );
    b.identity.lookups = [{ ...lookups![0]!, fields: ["stage"] }];
    expect(() => generate(b, spec)).toThrow("The service can choose stage");
    b.identity.lookups = [{ ...lookups![0]!, fields: ["name", "stage"] }];
    expect(() => generate(b, { ...spec, omitRequests: ["stage"] })).toThrow(
      "can't look for an existing resource without stage",
    );
  });

  it("searches in the place that an added key field selects", () => {
    const b = structuredClone(activity);
    const scope = { path: "scope", field: "scope" };
    const { requiredBy: _, ...name } = structuredClone(
      b.fields.find((field) => field.name === "name")!,
    );
    b.fields.push({ ...name, name: "scope" });
    for (const call of b.calls) {
      if (/Activit(y|ies)$/.test(call.name)) call.sends.push(scope);
    }
    b.calls
      .find((call) => call.name === "ListActivities")!
      .returns.push({ path: "activities[].scope", field: "scope" });
    b.identity.lookups = [{ ...lookups![0]!, fields: ["name", "scope"] }];
    // The entry can have the ARN of a scope that the config names.
    expect(generate(b, { ...spec, keyFields: ["scope"] }).code).toMatch(
      /listActivities\(\{ \.\.\.\{\s*scope: params\.Scope,?\s*\}, nextToken: token \}\)[^]+\(entry\) => \[entry\.name\], \[params\.Title\]/,
    );
  });

  it("refuses a create if no search finds what it could return", () => {
    const b = structuredClone(activity);
    b.identity.lookups = [lookups![0]!, { ...lookups![0]!, fields: ["id"] }];
    expect(() => generate(b, spec)).toThrow("a single unique lookup");
    b.identity.lookups = [{ ...lookups![0]!, fields: ["creationDate"] }];
    expect(() => generate(b, spec)).toThrow("which the config can't rule out");
    b.identity.lookups = lookups;
    const list = b.calls.find((call) => call.name === "ListActivities")!;
    list.returns = list.returns.filter(({ path }) => path !== "nextToken");
    expect(() => generate(b, spec)).toThrow("No call lists the resources");
  });

  it("searches with the read if that takes the name in place of the key", () => {
    const cluster = loadBlueprint(
      join(repo, `${awsInstalled}ecs/cluster.json`),
    );
    const required = { required: true };
    const choose = (b = cluster, race = {}, more = {}) =>
      generate(b, {
        blueprint: b.id,
        deletes: false,
        tags: false,
        acceptCreateRace: {
          createEvidence: "The same arguments return the existing cluster.",
          readEvidence: "The name is unique in the account and Region.",
          ...race,
        },
        deletedStates: { status: ["INACTIVE"] },
        missingReasons: { "failures[].reason": ["MISSING"] },
        waitStates: { attachmentsStatus: ["UPDATE_IN_PROGRESS"] },
        updateCalls: ["UpdateCluster", "PutClusterCapacityProviders"],
        fields: {
          clusterName: required,
          settings: required,
          configuration: { ...required, external: true },
          capacityProviders: { ...required, external: true },
          defaultCapacityProviderStrategy: { ...required, external: true },
          serviceConnectDefaults: { ...required, external: true },
        },
        ...more,
      }).code;
    expect(() => choose()).toThrow(
      "If DescribeClusters also finds a resource by its clusterName in place of clusterArn, set acceptCreateRace.readByNameEvidence",
    );
    const race = { readByNameEvidence: "It takes names or full ARNs." };
    const search = /const findExisting = [^]+?\n\s*\};\n/.exec(
      choose(cluster, race),
    )![0];
    expect(search).toMatch(/clusters: \[\s*params\.ClusterName,?\s*\]/);
    expect(search).toContain("[entry.clusterName], [params.ClusterName]");
    // A deleted cluster doesn't block a new one, and a failed read does.
    expect(search).toContain('!["INACTIVE"].includes(String(entry.status))');
    expect(search).toContain('!["MISSING"].includes(String(entry.reason))');

    // The name alone doesn't say which of the resources it is.
    const b = structuredClone(cluster);
    b.identity.lookups![0]!.fields = ["clusterName", "settings"];
    expect(() => choose(b, race)).toThrow("before the create.");
    const listed = { ...spec.acceptCreateRace, ...race };
    expect(() =>
      generate(activity, { ...spec, acceptCreateRace: listed }),
    ).toThrow("Leave out readByNameEvidence, because ListActivities lists");
    b.identity.fields = ["clusterName"];
    for (const call of b.calls) {
      const key = call.sends.find(
        (entry) => "field" in entry && entry.field === "clusterArn",
      );
      if (key) Object.assign(key, { field: "clusterName" });
    }
    expect(() => choose(b, race)).toThrow("because deploy reads the key");
  });

  it("refuses a search that could miss a resource or print a secret", () => {
    const failing = structuredClone(activity);
    failing.calls
      .find((call) => call.name === "ListActivities")!
      .returns.push({ path: "errors[].code" } as never);
    expect(() => generate(failing, spec)).toThrow(
      "No call lists the resources",
    );
    const secret = structuredClone(activity);
    secret.fields.find((field) => field.name === "name")!.sensitive = true;
    expect(() => generate(secret, spec)).toThrow(
      "can't look for an existing resource by name, because it is sensitive",
    );
  });

  it("says that the search can miss a new resource", () => {
    const code = (choice: object) =>
      generate(activity, { ...spec, ...choice }).code.replace(
        /\s+\*?\s*/g,
        " ",
      );
    expect(code({ readLagsCreate: true, readLagSeconds: 30 })).toContain(
      "The search can also miss a resource that was created in the last 30 seconds.",
    );
  });
});

it("leaves out of a read what only AWS sets inside an input", () => {
  const b = structuredClone(scheduleGroup);
  const name = b.fields.find((field) => field.name === "Name")!;
  const { requiredBy: _, createOnly: __, ...member } = structuredClone(name);
  b.fields.push({
    ...member,
    name: "Window",
    type: "object",
    updatedBy: ["UpdateGroup"],
    requiredBy: [{ call: "CreateScheduleGroup" }],
    fields: [
      { ...member, name: "Hour" },
      { ...member, name: "NextRun", role: "output" },
    ],
  });
  const send = { path: "Window", field: "Window" };
  b.calls.find((c) => c.name === "CreateScheduleGroup")!.sends.push(send);
  b.calls.find((c) => c.name === "GetScheduleGroup")!.returns.push(send);
  b.calls.push({
    ...structuredClone(b.calls.find((c) => c.name === "GetScheduleGroup")!),
    name: "UpdateGroup",
    sends: [{ path: "Name", field: "Name" }, send],
  });
  b.operations
    .find((op) => op.name === "update")!
    .steps.push({ oneOfCalls: ["UpdateGroup"] });
  const { code } = generate(b, groupSpec);
  expect(code).toContain('withoutOutputs(output.Window, ["NextRun"])');
  expect(code).not.toContain("NextRun:");
});

describe("an AWS resource that the calls take in a list", () => {
  const certificate = loadBlueprint(
    join(
      repo,
      `${awsInstalled}elastic-load-balancing-v2/listener-certificate.json`,
    ),
  );
  const spec = {
    blueprint: certificate.id,
    deletes: false,
    acceptCreateRace: {
      createEvidence: "The listener and certificate are the whole key.",
      readEvidence: "Both calls accept only ARNs.",
    },
    fields: {
      ListenerArn: { external: true },
      CertificateArn: { external: true },
    },
  };

  it("sends a list with only this resource", () => {
    // The default certificate of the listener is in the list too.
    const deletedStates = { IsDefault: ["true"] };
    const { code } = generate(certificate, { ...spec, deletedStates });
    expect(code).toContain('!["true"].includes(String(entry.IsDefault))');
    const list = (source: string) =>
      `Certificates: [{ CertificateArn: ${source}.CertificateArn, }]`;
    expect(code).toContain(list("params"));
    expect(code).toContain(list("key"));
  });

  it("asks whether a call keeps the other entries", () => {
    const b = structuredClone(certificate);
    const name = "AddListenerCertificates";
    b.calls.find((call) => call.name === name)!.name = "SetCertificates";
    b.operations.find((op) => op.name === "create")!.steps[0]!.oneOfCalls = [
      "SetCertificates",
    ];
    expect(() => generate(b, spec)).toThrow(
      "SetCertificates sends the resource as an entry of Certificates. Set listEvidence",
    );
    const listEvidence = "The reference says that it adds certificates.";
    expect(generate(b, { ...spec, listEvidence }).code).toContain(
      "setCertificates(createRequest(params))",
    );
  });

  it("refuses evidence that no call needs", () => {
    expect(() =>
      generate(certificate, { ...spec, listEvidence: "It adds." }),
    ).toThrow("No call needs listEvidence");
  });

  it("fails a read that lists another failure than a missing resource", () => {
    const b = structuredClone(certificate);
    b.calls
      .find((call) => call.name === "DescribeListenerCertificates")!
      .returns.push(
        { path: "errors[].code" } as never,
        { path: "unprocessed[].Arn" } as never,
      );
    expect(() => generate(b, spec)).toThrow(
      "lists what it can't read in errors and unprocessed. Set missingReasons",
    );
    const code = (missingReasons: Record<string, string[]>) =>
      generate(b, { ...spec, missingReasons }).code;
    expect(code({ "errors[].code": ["NotFound"] })).toContain(
      'failures: [...(page.errors ?? []).filter((entry) => !["NotFound"].includes(String(entry.code))), ...(page.unprocessed ?? [])]',
    );
    expect(code({})).toContain("failures: [...(page.errors ?? []), ...");
    // The failures of the read aren't about the delete.
    b.calls
      .find((call) => call.name === "RemoveListenerCertificates")!
      .returns.push({ path: "errors[].code" } as never);
    expect(code({})).toContain(
      'checkFailures("RemoveListenerCertificates", output.errors);',
    );
    expect(() => code({ "errors[].reason": ["NotFound"] })).toThrow(
      "missingReasons needs one member of the entries in errors",
    );
    expect(() =>
      generate(certificate, { ...spec, missingReasons: {} }),
    ).toThrow("lists no failures for missingReasons");
  });
});

it("refuses an AWS update that only adds to a value", () => {
  const b = structuredClone(scheduleGroup);
  const name = b.fields.find((field) => field.name === "Name")!;
  const { requiredBy: _, createOnly: __, ...field } = structuredClone(name);
  b.fields.push({
    ...field,
    name: "Members",
    type: "list<string>",
    updatedBy: ["UpdateGroup"],
  });
  const send = { path: "Members", field: "Members" };
  b.calls.find((c) => c.name === "CreateScheduleGroup")!.sends.push(send);
  const get = b.calls.find((c) => c.name === "GetScheduleGroup")!;
  get.returns.push(send);
  const update = {
    ...structuredClone(get),
    name: "UpdateGroup",
    sends: [{ path: "Name", field: "Name" }, { ...send }],
  };
  b.calls.push(update);
  const step = { oneOfCalls: ["UpdateGroup"] as [string] };
  b.operations.find((op) => op.name === "update")!.steps.push(step);
  const spec = { ...groupSpec, fields: { Members: { required: true } } };
  expect(generate(b, spec).code).toContain("Members: params.Members");

  update.sends[1]!.path = "AddMembers";
  expect(() => generate(b, spec)).toThrow("only a part of Members");

  // Both would get the whole value, so the update would remove every member.
  update.sends[1]!.path = "MembersToAdd";
  update.sends.push({ path: "MembersToRemove", field: "Members" });
  expect(() => generate(b, spec)).toThrow("only a part of Members");
  const addOnly = {
    ...spec,
    omitRequests: [...spec.omitRequests, "MembersToRemove"],
  };
  expect(() => generate(b, addOnly)).toThrow("only a part of Members");
  update.sends.pop();

  update.sends[1]!.path = "Members";
  const members = b.fields.at(-1)!;
  members.onOmittedEntries = { entries: "kept", claims: {} as never };
  expect(() => generate(b, spec)).toThrow("keeps the entries of Members");
  delete members.onOmittedEntries;

  update.name = step.oneOfCalls[0] = "AddMembers";
  b.fields.at(-1)!.updatedBy = ["AddMembers"];
  expect(() => generate(b, spec)).toThrow("only a part of Members");
});

it("uses a unique name as the key if the calls don't take the ID", () => {
  const b = structuredClone(scheduleGroup);
  const id = structuredClone(b.fields.find((field) => field.name === "Arn")!);
  b.fields.push({ ...id, name: "GroupId" });
  b.identity.fields = ["GroupId"];
  const spec = { ...groupSpec, tags: false };
  expect(() => generate(b, spec)).toThrow(/full key\.$/);
  const key = ["Name"];
  const unproven = "doesn't say that the config can set a unique Name";
  expect(() => generate(b, { ...spec, key })).toThrow(unproven);

  const name = { fields: key, via: "read", unique: true, claims: {} } as never;
  b.identity.lookups = [name];
  expect(() => generate(b, spec)).toThrow('set key to ["Name"]');
  const { code } = generate(b, { ...spec, key });
  expect(code).toContain("Name: key.Name");
  expect(code).toContain("Refusing to take over an existing");
  expect(code).not.toContain("GroupId");

  // The blueprint says that the name is unique, but not what the create does.
  const creation = b.operations.find((op) => op.name === "create")!;
  const { onCreateIfExists, notes } = creation;
  delete creation.onCreateIfExists;
  // These notes say that a repeated create is disputed, so codegen would ask
  // for acceptCreateRace.
  creation.notes = [];
  delete b.calls.find(({ name }) => name === "CreateScheduleGroup")!.notes;
  expect(() => generate(b, { ...spec, key })).toThrow(
    "might return or change an existing resource with the same Name. If it always fails, set newKeyEvidence",
  );
  const proven = { ...spec, key, newKeyEvidence: "The docs say so." };
  expect(generate(b, proven).code).toBe(code);
  const evidence = { createEvidence: "docs", readEvidence: "docs" };
  const race = { ...spec, key, acceptCreateRace: evidence };
  expect(generate(b, race).code).toContain("overwrites it or takes it over");
  Object.assign(creation, { onCreateIfExists, notes });

  expect(code).not.toContain("renames");
  b.identity.lookups = [{ ...(name as object), mutable: true } as never];
  expect(generate(b, { ...spec, key }).code).toContain("If someone renames it");

  // A read can take only the ID. The list then has to have the name.
  const call = (name: string) => b.calls.find((call) => call.name === name)!;
  call("GetScheduleGroup").sends = [{ path: "GroupId", field: "GroupId" }];
  expect(() => generate(b, { ...spec, key })).toThrow(
    "set readCall to ListScheduleGroups",
  );
  const list = {
    key,
    readCall: "ListScheduleGroups",
    omitRequests: ["ClientToken", "NamePrefix"],
  };
  expect(generate(b, { ...spec, ...list }).code).toContain(
    "(entry) => [entry.Name], [key.Name]",
  );

  b.identity.lookups = [{ ...(name as object), conflicts: ["?"] } as never];
  expect(() => generate(b, { ...spec, key })).toThrow(unproven);
  b.identity.lookups = [{ ...(name as object), fields: ["Arn"] } as never];
  expect(() => generate(b, { ...spec, key: ["Arn"] })).toThrow("unique Arn");
});

describe("the states of an AWS resource that changes", () => {
  const poll = { call: "GetScheduleGroup", field: "State" };

  /** Gives the group these states, and a field that an update changes. */
  function group(values: [string, ...string[]], createPoll?: object) {
    const b = structuredClone(scheduleGroup);
    b.fields.find((field) => field.name === "State")!.values = values;
    const name = b.fields.find((field) => field.name === "Name")!;
    const { requiredBy: _, createOnly: __, ...field } = structuredClone(name);
    b.fields.push({ ...field, name: "Color", updatedBy: ["UpdateColor"] });
    const send = { path: "Color", field: "Color" };
    const get = b.calls.find((c) => c.name === "GetScheduleGroup")!;
    get.returns.push(send);
    b.calls.find((c) => c.name === "CreateScheduleGroup")!.sends.push(send);
    b.calls.push({
      ...structuredClone(get),
      name: "UpdateColor",
      sends: [{ path: "Name", field: "Name" }, send],
    });
    b.operations
      .find((op) => op.name === "update")!
      .steps.push({ oneOfCalls: ["UpdateColor"] });
    b.operations.find((op) => op.name === "create")!.steps[0]!.poll =
      createPoll as never;
    return b;
  }
  const spec = { ...groupSpec, fields: { Color: { required: true } } };
  const ready = { ...poll, succeedsWhen: ["ACTIVE"] };
  const readStates = (b: typeof scheduleGroup, choice: object = {}) =>
    /checkState\([^]+?(\{"changing.+?\}), context/.exec(
      generate(b, { ...spec, ...choice }).code,
    )![1];

  it("waits only in a state that the service ends", () => {
    const own = ["VALIDATING", "ASSOCIATING", "failing"];
    const others = ["AWAITING_APP_CNAME", "PENDING_VALIDATION", "STOPPED"];
    expect(readStates(group(["ACTIVE", ...own, ...others], ready))).toBe(
      JSON.stringify({ changing: own, failed: [] }),
    );
    const b = group(["ACTIVE", "INITIALIZED"], ready);
    expect(() => generate(b, spec)).toThrow("the state INITIALIZED by itself");
    const waitStates = { State: ["INITIALIZED"] };
    expect(readStates(b, { waitStates })).toContain("INITIALIZED");
  });

  it("fails in a state of a failure that the blueprint only lists", () => {
    const failed = ["CREATE_FAILED", "ERROR", "INVALID_SUBNET_ID"];
    const others = ["RESTORE_FAILED", "UPDATE_FAILED"];
    const b = group(["ACTIVE", ...failed, ...others], ready);
    expect(readStates(b)).toBe(JSON.stringify({ changing: [], failed }));
    const waitStates = { State: ["NEW"] };
    expect(readStates(b, { waitStates })).toBe(
      JSON.stringify({ changing: ["NEW"], failed }),
    );
  });

  it("waits for an update if only the create says how to poll", () => {
    const b = group(["ACTIVE", "UPDATING", "UPDATE_FAILED"], ready);
    const { code } = generate(b, spec);
    expect(code).toMatch(/update: async \([^)]+\) =>\s+keepContext\(context,/);
    expect(code).toContain(
      '{"changing":["UPDATING"],"failed":["UPDATE_FAILED"]}',
    );
  });

  it("asks when the blueprint doesn't say how to poll a create", () => {
    const b = group(["ACTIVE", "CREATING"]);
    expect(() => generate(b, spec)).toThrow("Set waitStates to the values of");
    expect(generate(b, { ...spec, waitStates: {} }).code).not.toContain(
      "checkState",
    );
  });
});

it("waits for an AWS resource that changes after a call returns", () => {
  const b = structuredClone(scheduleGroup);
  const state = b.fields.find((field) => field.name === "State")!;
  state.values = ["ACTIVE", "CREATING", "PENDING_ACCEPTANCE", "CREATE_FAILED"];
  const poll = { call: "GetScheduleGroup", field: "State" };
  b.operations.find((op) => op.name === "create")!.steps[0]!.poll = {
    ...poll,
    succeedsWhen: ["ACTIVE"],
    failsWhen: ["CREATE_FAILED"],
  };
  b.operations.find((op) => op.name === "delete")!.steps[0]!.poll = {
    ...poll,
    succeedsWhen: { absent: true },
  };
  const { code } = generate(b, groupSpec);
  expect(code).toContain("read: async (key, context) =>");
  // A person accepts the other state, which can take any time.
  expect(code).toContain(
    'output.State, {"changing":["CREATING"],"failed":["CREATE_FAILED"]}, context',
  );
  expect(code).toContain("if (context?.deleting) {");

  delete state.values;
  expect(() => generate(b, groupSpec)).toThrow("Set waitStates");
  const choose = (waitStates: object) =>
    generate(b, { ...groupSpec, waitStates }).code;
  expect(choose({ State: ["NEW"] })).toContain('"changing":["NEW"]');
  expect(choose({})).not.toContain("checkState");
  expect(() => choose({ Other: ["NEW"] })).toThrow("waitStates needs");
});

describe("an AWS resource with several calls for an operation", () => {
  const wait = { call: "GetScheduleGroup", field: "State" };

  /** Gives the group two mutable fields, which have an update each. */
  function twoUpdates() {
    const b = structuredClone(scheduleGroup);
    b.fields.find((field) => field.name === "State")!.values = [
      "ACTIVE",
      "UPDATING",
    ];
    const name = b.fields.find((field) => field.name === "Name")!;
    const { requiredBy: _, createOnly: __, ...field } = structuredClone(name);
    const create = b.calls.find((c) => c.name === "CreateScheduleGroup")!;
    const get = b.calls.find((c) => c.name === "GetScheduleGroup")!;
    const { steps } = b.operations.find((op) => op.name === "update")!;
    for (const path of ["Color", "Size"]) {
      const call = `Update${path}`;
      b.fields.push({ ...field, name: path, updatedBy: [call] });
      const send = { path, field: path };
      create.sends.push(send);
      get.returns.push(send);
      b.calls.push({
        ...structuredClone(get),
        name: call,
        sends: [{ path: "Name", field: "Name" }, send],
      });
      steps.push({
        oneOfCalls: [call],
        when: `the ${path} differs`,
        poll: { ...wait, succeedsWhen: ["ACTIVE"] },
      });
    }
    const fields = { Color: { required: true }, Size: { required: true } };
    return { b, steps, spec: { ...groupSpec, fields } };
  }

  it("makes the update of each field that changed", () => {
    const { b, spec } = twoUpdates();
    expect(() => generate(b, spec)).toThrow("Expected a single update call");
    const updateCalls = ["UpdateColor", "UpdateSize"];
    const { code } = generate(b, { ...spec, updateCalls });
    expect(code).toMatch(
      /if \("Color" in patch\) \{\s+if \(done < 1\) \{[^]+updateColor\([^]+done: 1[^]+if \(done === 1\)[^]+if \("Size" in patch\) \{\s+if \(done < 2\)[^]+done: 2/,
    );
    expect(code).toMatch(
      /updateSizeRequest = [^;]+\{\s*Name: key.Name,\s*Size/,
    );
    expect(() =>
      generate(b, { ...spec, updateCalls: updateCalls.toReversed() }),
    ).toThrow("in the blueprint's order");
  });

  it("refuses an update that would leave a field unchanged", () => {
    const { b, steps, spec } = twoUpdates();
    expect(() =>
      generate(b, { ...spec, updateCalls: ["UpdateColor"] }),
    ).toThrow("how to update Size. UpdateSize can change it");
    expect(() => generate(b, { ...spec, updateCalls: [] })).toThrow(
      "how to update Color. UpdateColor can change it",
    );
    // The call can take a field that doesn't name it.
    const silent = structuredClone(b);
    for (const { name } of [{ name: "Color" }, { name: "Size" }]) {
      delete silent.fields.find((field) => field.name === name)!.updatedBy;
    }
    expect(() => generate(silent, { ...spec, updateCalls: [] })).toThrow(
      "updateCalls leaves out UpdateColor, which can change Color",
    );
    const idle = structuredClone(b);
    idle.fields = idle.fields.filter(
      ({ name }) => name !== "Color" && name !== "Size",
    );
    for (const call of idle.calls) {
      const isOther = ({ path }: { path: string }) =>
        path !== "Color" && path !== "Size";
      call.sends = call.sends.filter(isOther);
      call.returns = call.returns.filter(isOther);
    }
    const none = { ...groupSpec, updateCalls: [] };
    expect(generate(idle, none).code).not.toContain("updateColor");
    b.fields.at(-1)!.updatedBy = ["UpdateColor", "UpdateSize"];
    b.calls
      .find((c) => c.name === "UpdateColor")!
      .sends.push({ path: "Size", field: "Size" });
    const updateCalls = steps.slice(-2).map((step) => step.oneOfCalls[0]);
    expect(() => generate(b, { ...spec, updateCalls })).toThrow(
      "both change Size",
    );

    const color = b.fields.find((field) => field.name === "Color")!;
    color.type = "object";
    color.fields = [{ ...b.fields.at(-1)!, name: "Hue", updatedBy: ["Other"] }];
    expect(() => generate(b, { ...spec, updateCalls })).toThrow(
      "UpdateColor does not change Color.Hue",
    );
    const change = (member: object) => () => {
      const { updatedBy: _, ...hue } = b.fields.at(-1)!;
      color.fields = [{ ...hue, name: "Hue", ...member }];
      return generate(b, { ...spec, updateCalls });
    };
    expect(change({ createOnly: true })).toThrow("does not change Color.Hue");
    expect(change({ acceptedBy: ["CreateScheduleGroup"] })).toThrow(
      "UpdateColor does not accept Color.Hue",
    );
    expect(change({ acceptedBy: ["UpdateColor"] })).toThrow(
      "CreateScheduleGroup does not accept Color.Hue",
    );
    expect(change({ neverReturned: { claims: {} } })).toThrow(
      "never returns Color.Hue",
    );
  });

  it("refuses an update that needs a call the resource doesn't make", () => {
    const { b, steps, spec } = twoUpdates();
    const stop = structuredClone(b.calls.find((c) => c.name === "UpdateSize")!);
    stop.sends = stop.sends.filter(({ path }) => path === "Name");
    b.calls.push({ ...stop, name: "StopGroup" });
    const step = { oneOfCalls: ["StopGroup"] as [string] };
    steps.splice(-2, 0, { ...step, when: "the group is running" });
    const size = steps.at(-1)!;
    size.dependsOn = { calls: ["StopGroup"], claims: {} } as never;
    const updateCalls = ["UpdateColor", "UpdateSize"];
    const make = (choice: object) => () =>
      generate(b, { ...spec, updateCalls, ...choice }).code;

    expect(make({})).toThrow("UpdateSize can need StopGroup first");
    const leftOutCalls = { StopGroup: "UpdateSize fails while it runs." };
    expect(make({ leftOutCalls })()).toContain("updateSize(");
    // The call changes no field, so the resource can't make it when needed.
    expect(make({ updateCalls: ["StopGroup", ...updateCalls] })).toThrow(
      "StopGroup changes no field of the resource",
    );

    // Without a condition, the call is always needed.
    steps.at(-3)!.when = undefined;
    expect(make({ leftOutCalls })).toThrow("UpdateSize needs StopGroup");

    // The resource makes UpdateColor when it is needed.
    size.dependsOn = { calls: ["UpdateColor"], claims: {} } as never;
    expect(make({})()).toContain("updateSize(");
    expect(make({ leftOutCalls })).toThrow("Leave out leftOutCalls.StopGroup");
  });

  it("leaves out only a conditional step of a delete", () => {
    const b = structuredClone(scheduleGroup);
    const { steps } = b.operations.find((op) => op.name === "delete")!;
    const stop = { oneOfCalls: ["GetScheduleGroup"] as [string] };
    steps.unshift({ ...stop, when: "the group is running" });
    expect(() => generate(b, groupSpec)).toThrow("deleteCall to DeleteSched");
    const spec = { ...groupSpec, deleteCall: "DeleteScheduleGroup" };
    expect(generate(b, spec).code).toContain("deleteScheduleGroup(");
    steps[0] = stop;
    expect(() => generate(b, spec)).toThrow("Expected a single delete call");
  });

  it("makes the call that a delete depends on, in the states that need it", () => {
    const b = structuredClone(scheduleGroup);
    const state = b.fields.find((field) => field.name === "State")!;
    state.values = ["ACTIVE", "STOPPING", "STOPPED"];
    const { steps } = b.operations.find((op) => op.name === "delete")!;
    const [remove] = steps;
    delete remove!.poll;
    remove!.dependsOn = { calls: ["StopGroup"] } as never;
    const stop = { oneOfCalls: ["StopGroup"] as [string], when: "It runs." };
    steps.unshift(stop);
    const call = structuredClone(
      b.calls.find((c) => c.name === "DeleteScheduleGroup")!,
    );
    b.calls.push({ ...call, name: "StopGroup" });
    const choose = (beforeDelete?: unknown, choice: object = {}) =>
      generate(b, {
        ...groupSpec,
        deleteCall: "DeleteScheduleGroup",
        waitForDelete: false,
        beforeDelete,
        ...choice,
      }).code;
    expect(() => choose()).toThrow(
      "needs StopGroup first. The blueprint says when: It runs. Set beforeDelete",
    );
    expect(choose(false)).not.toContain("stopGroup");
    const when = { State: ["ACTIVE"] };
    expect(() => choose({ call: "StopGroup", when })).toThrow("evidence");
    const evidence = "It stops only this group.";
    const chosen = { call: "StopGroup", when, evidence };
    expect(choose(chosen)).toMatch(
      /if \(!current\) return;\s+const needed = \["ACTIVE"\][^;]+current.State\)\);\s+if \(needed\) \{[^]+stopGroup\(\{ Name: key.Name, [^]+deleteScheduleGroup\(/,
    );
    expect(choose(chosen)).not.toContain("preparing");
    // The delete is made even if the first call finds nothing to stop.
    expect(choose(chosen)).toMatch(
      /stopGroup\([^]+?if \(known\?\.kind !== "not found"\)\s+throw[^]+deleteScheduleGroup\(/,
    );

    // The delete waits until the service has stopped the group.
    Object.assign(steps[0]!, {
      poll: {
        call: "GetScheduleGroup",
        field: "State",
        succeedsWhen: ["STOPPED"],
        failsWhen: ["STOP_FAILED"],
      },
    });
    const code = choose(chosen);
    expect(code).toContain("{ preparing: true }");
    expect(code).toContain('needed || !["STOPPED"].includes(state)');
    expect(code).toContain('"failed":["STOP_FAILED"]');
    // A stopped group still exists, and an earlier deploy can have stopped it.
    expect(code).not.toContain('["STOPPED"].includes(String(output');
    expect(code).toMatch(
      /else\s+checkState\([^]+?"changing":\["STOPPING"\],"failed":\[\][^]+deleteScheduleGroup\(/,
    );
    for (const gone of ["ACTIVE", "STOPPED"]) {
      const deletedStates = { State: [gone] };
      expect(() => choose(chosen, { deletedStates })).toThrow(
        `Remove ${gone} from deletedStates`,
      );
    }

    expect(() => choose({ ...chosen, when: { State: ["GONE"] } })).toThrow(
      "State can't be GONE",
    );
    expect(() => choose({ ...chosen, when: { Color: ["RED"] } })).toThrow(
      "one field that the read returns",
    );
    expect(() => choose({ ...chosen, call: "GetScheduleGroup" })).toThrow(
      "a conditional call of the delete",
    );
    b.calls.at(-1)!.sends.push({
      path: "Mode",
      type: "string",
      required: true,
    } as never);
    expect(() => choose(chosen)).toThrow("needs a value for Mode");
    const send = { Mode: "soft" };
    expect(choose({ ...chosen, send })).toContain('Mode: "soft" as const');
    b.calls.at(-1)!.sends.push({
      path: "DeletionProtection",
      type: "boolean",
    } as never);
    const off = { ...send, DeletionProtection: false };
    expect(() => choose({ ...chosen, send: off })).toThrow(
      "must not turn off a protection",
    );
  });

  it("sends the lock token of the last read", () => {
    const b = structuredClone(scheduleGroup);
    const arn = b.fields.find((field) => field.name === "Arn")!;
    b.fields.push({
      ...arn,
      name: "LockToken",
      requiredBy: [{ call: "DeleteScheduleGroup" }],
    } as typeof arn);
    const send = { path: "LockToken", field: "LockToken" };
    b.calls.find((c) => c.name === "DeleteScheduleGroup")!.sends.push(send);
    expect(() => generate(b, groupSpec)).toThrow("sends LockToken");
    b.calls.find((c) => c.name === "GetScheduleGroup")!.returns.push(send);
    const { code } = generate(b, groupSpec);
    expect(code).toContain("LockToken: output.LockToken");
    expect(code).toContain("deleteRequest(key, await readOutput(key))");
  });
});

it("leaves out the members that AWS fills in", () => {
  const proxy = loadBlueprint(join(repo, `${awsInstalled}rds/db-proxy.json`));
  const tags = loadBlueprint(join(repo, `${awsInstalled}rds/tags.json`));
  const related = new Map([[tags.id, tags]]);
  const file = "packages/aws/src/resources/rds/rdsdb-proxy.resource.json";
  const proxySpec = JSON.parse(readFileSync(join(repo, file), "utf8"));
  const choose = (name: string, choice: object) => ({
    ...proxySpec,
    fields: {
      ...proxySpec.fields,
      [name]: { ...proxySpec.fields[name], ...choice },
    },
  });
  const filledIn = "The live test.";
  expect(generate(proxy, choose("Auth", { filledIn }), related).code).toMatch(
    /withoutFilledIn\(\{[^]+\}, params, \["Auth"\]\)/,
  );
  expect(() =>
    generate(proxy, choose("RequireTLS", { filledIn }), related),
  ).toThrow("Leave out filledIn for RequireTLS");
});

it("finds a deleted resource and a removed value of a read", () => {
  const version = loadBlueprint(
    join(repo, `${awsInstalled}route53/traffic-policy-version.json`),
  );
  const choose = (choice: object, comment: object) =>
    generate(version, {
      blueprint: version.id,
      deletes: false,
      fields: {
        Id: { external: true },
        Comment: { default: "", clear: "", ...comment },
      },
      ...choice,
    }).code;
  const omittedWhenUnset = "The live test.";

  // GetTrafficPolicy still returns a version that was deleted.
  expect(choose({}, {})).toContain("getTrafficPolicy(");
  const listed = { readCall: "ListTrafficPolicyVersions" };
  const code = choose(listed, { omittedWhenUnset });
  expect(code).not.toContain("getTrafficPolicy(");
  expect(code).toMatch(
    /\(entry\) => \[entry\.Id, entry\.Version\],\s+\[key\.Id, key\.Version\]/,
  );

  expect(choose(listed, {})).toContain("Comment: output.Comment,");
  expect(code).toContain('Comment: output.Comment ?? "",');
  expect(() => choose(listed, { default: null, omittedWhenUnset })).toThrow(
    "omittedWhenUnset needs an AWS field with a default other than null, not Comment",
  );
});

describe("an IAM role", () => {
  const role = loadBlueprint(join(repo, `${awsInstalled}iam/role.json`));
  const encoded = { urlEncoded: "GetRole returns it URL-encoded." };
  const setBoundary = "PutRolePermissionsBoundary";
  const removeBoundary = "DeleteRolePermissionsBoundary";
  const updates = ["UpdateRole", "UpdateAssumeRolePolicy", setBoundary];
  const fields = {
    AssumeRolePolicyDocument: encoded,
    Description: { default: "", clear: "" },
    MaxSessionDuration: { clear: 3600 },
    MaxSigninSessionDuration: { rejectClear: "It stays set." },
    PermissionsBoundary: { external: true },
  };
  const roleSpec = {
    blueprint: role.id,
    deletes: false,
    updateCalls: [...updates, removeBoundary],
    omitRequests: ["ResetMaxSigninSessionDuration"],
    fields,
  };
  const withField = (name: keyof typeof fields, choice: object) => ({
    ...roleSpec,
    fields: { ...fields, [name]: { ...fields[name], ...choice } },
  });

  it("decodes the policy that a read returns, and sends it as it is", () => {
    const { code } = generate(role, roleSpec);
    expect(code).toContain("read: async (key, _context, params) =>");
    expect(code).toMatch(
      /return withDecodedJson\(\{[^]+\}, params, \["AssumeRolePolicyDocument"\]\)/,
    );
    expect(code).toContain("PolicyDocument: params.AssumeRolePolicyDocument");
  });

  it("accepts a policy that a read returns with other white space", () => {
    const answer = { urlEncoded: undefined, reformatted: "The live test." };
    expect(
      generate(role, withField("AssumeRolePolicyDocument", answer)).code,
    ).toContain("return withDecodedJson(");
    expect(() =>
      generate(role, withField("MaxSessionDuration", answer)),
    ).toThrow("Leave out reformatted for MaxSessionDuration");
  });

  it("asks whether a policy is URL-encoded, and never assumes it", () => {
    const { AssumeRolePolicyDocument: _, ...others } = fields;
    expect(() => generate(role, { ...roleSpec, fields: others })).toThrow(
      "set urlEncoded in fields.AssumeRolePolicyDocument to the evidence",
    );
    const answer = { urlEncoded: false };
    expect(
      generate(role, withField("AssumeRolePolicyDocument", answer)).code,
    ).not.toContain("withDecodedJson");
    expect(() =>
      generate(role, withField("MaxSessionDuration", encoded)),
    ).toThrow("Leave out urlEncoded for MaxSessionDuration");

    // The blueprints of the other policies say it in a note of the read.
    const policy = loadBlueprint(
      join(repo, `${awsInstalled}iam/group-policy.json`),
    );
    expect(() =>
      generate(policy, {
        blueprint: policy.id,
        deletes: false,
        acceptCreateRace: { createEvidence: "x", readEvidence: "x" },
        fields: { GroupName: { external: true } },
      }),
    ).toThrow("set urlEncoded in fields.PolicyDocument to the evidence");
  });

  it("removes the permissions boundary with the call for that", () => {
    const { code } = generate(role, roleSpec);
    expect(code).toMatch(
      /if \("PermissionsBoundary" in patch\) \{\s+if \(params.PermissionsBoundary == null\) \{[^]+?await iam.deleteRolePermissionsBoundary\(\{\s*RoleName: key.RoleName,?\s*\}\)[^]+?if \(readParams\(output\).PermissionsBoundary !== null\) throw[^]+?\} else \{[^]+?await iam.putRolePermissionsBoundary\(/,
    );
    expect(code).toContain(
      "PermissionsBoundary: params.PermissionsBoundary!.PermissionsBoundaryArn",
    );
    // A read must show that someone removed the boundary.
    expect(code).toContain('["PermissionsBoundaryType"]) ?? null');
    expect(() =>
      generate(role, withField("PermissionsBoundary", { required: true })),
    ).toThrow("so leave out required");
  });

  it("can refuse to remove the permissions boundary instead", () => {
    const choice = { rejectClear: "Keep the boundary." };
    const { code } = generate(role, {
      ...withField("PermissionsBoundary", choice),
      updateCalls: updates,
    });
    expect(code).not.toContain("deleteRolePermissionsBoundary");
    expect(code).toContain(
      "PermissionsBoundary: params.PermissionsBoundary!.PermissionsBoundaryArn",
    );
  });

  it("refuses a removing call that could do something else", () => {
    const changed = (change: (blueprint: typeof role) => void) => () => {
      const blueprint = structuredClone(role);
      change(blueprint);
      return generate(blueprint, roleSpec);
    };
    const fieldOf = (b: typeof role, name: string) =>
      b.fields.find((field) => field.name === name)!;
    const callOf = (b: typeof role) =>
      b.calls.find(({ name }) => name === removeBoundary)!;
    const problem =
      "must take only the key and change only PermissionsBoundary";
    expect(
      changed((b) => callOf(b).sends.push({ path: "Force", type: "boolean" })),
    ).toThrow(problem);
    expect(
      changed((b) => {
        fieldOf(b, "Description").clearedBy = [removeBoundary];
      }),
    ).toThrow(problem);
    expect(
      changed((b) => {
        delete fieldOf(b, "PermissionsBoundary").readWhenNeverSet;
      }),
    ).toThrow("doesn't say that a read leaves out PermissionsBoundary");
  });
});

describe("an AWS resource whose calls need more than its key", () => {
  /** Gives the group an assigned ID as its key. */
  function byArn() {
    const b = structuredClone(scheduleGroup);
    b.identity.fields = ["Arn"];
    return b;
  }
  const spec = { ...groupSpec, newKeyEvidence: "A repeated name fails." };
  const calls = ["CreateScheduleGroup", "GetScheduleGroup"];
  calls.push("DeleteScheduleGroup");

  it("sends the parent in every call, and doesn't find the resource by it", () => {
    const b = byArn();
    const name = b.fields.find((field) => field.name === "Name")!;
    const { requiredBy: _, ...rest } = structuredClone(name);
    const references = { resource: "aws/ecs/cluster", field: "clusterArn" };
    b.fields.push({ ...rest, name: "Cluster", references } as never);
    for (const call of b.calls.filter(({ name }) => calls.includes(name))) {
      if (call.name !== calls[0]) call.sends = [{ path: "Arn", field: "Arn" }];
      call.sends.push({ path: "Cluster", field: "Cluster" });
    }
    // Without the cluster, each call would use the default one.
    for (const omitRequests of [["ClientToken"], ["ClientToken", "Cluster"]]) {
      const choices = { ...spec, omitRequests, fields: {} };
      expect(() => generate(b, choices)).toThrow("Add Cluster to keyFields");
    }
    const fields = { Cluster: { external: true } };
    const keyFields = ["Cluster"];
    const { code } = generate(b, { ...spec, fields, keyFields });
    expect(code).toMatch(/Key = \{\s+Cluster: string;\s+Arn: string;/);
    expect(code).toContain("Arn: key.Arn, Cluster: key.Cluster");
    expect(code).toContain("Cluster: params.Cluster");

    // A list can return the cluster's ARN for a cluster that the config names.
    const read = b.operations.find((op) => op.name === "read")!;
    read.steps[0]!.oneOfCalls = ["ListScheduleGroups"];
    const list = b.calls.find((call) => call.name === "ListScheduleGroups")!;
    list.sends.push({ path: "Cluster", field: "Cluster" });
    list.returns.push({ path: "ScheduleGroups[].Cluster", field: "Cluster" });
    const omitRequests = ["ClientToken", "NamePrefix"];
    const listed = { ...spec, omitRequests };
    expect(() => generate(b, listed)).toThrow("Add Cluster to keyFields");
    expect(generate(b, { ...listed, fields, keyFields }).code).toContain(
      "(entry) => [entry.Arn], [key.Arn]",
    );
    // A list that doesn't take the cluster has the entries of the others too.
    list.sends = list.sends.filter(({ path }) => path !== "Cluster");
    expect(generate(b, { ...listed, fields, keyFields }).code).toMatch(
      /\(entry\) => \[entry\.Cluster, entry\.Arn\], \[key\.Cluster, key\.Arn\]/,
    );
    list.returns = list.returns.filter(({ path }) => !/Cluster$/.test(path));
    expect(() => generate(b, { ...listed, fields, keyFields })).toThrow(
      "ListScheduleGroups neither takes nor returns Cluster",
    );
    const nested = { path: "ScheduleGroups[].Targets[].Cluster" };
    list.returns.push({ ...nested, field: "Cluster" });
    expect(() => generate(b, { ...listed, fields, keyFields })).toThrow(
      "ListScheduleGroups neither takes nor returns Cluster",
    );
  });

  it("accepts only a fixed input that a later call sends", () => {
    const b = byArn();
    const choose = (...keyFields: string[]) =>
      generate(b, { ...spec, keyFields });
    expect(() => choose("Color")).toThrow("Unknown top-level field Color");
    expect(() => choose("State")).toThrow("Remove State from keyFields");
  });

  it("refuses a field that an update can change", () => {
    const b = byArn();
    const name = b.fields.find((field) => field.name === "Name")!;
    const { requiredBy: _, ...rest } = structuredClone(name);
    b.fields.push({ ...rest, name: "Scope" });
    for (const call of b.calls.filter(({ name }) => calls.includes(name))) {
      if (call.name !== calls[0]) call.sends = [{ path: "Arn", field: "Arn" }];
      call.sends.push({ path: "Scope", field: "Scope" });
    }
    const scoped = { ...spec, keyFields: ["Scope"] };
    expect(() => generate(b, spec)).toThrow(
      "If GetScheduleGroup looks in another place without it, add Scope to keyFields",
    );
    expect(generate(b, scoped).code).toContain("Scope: key.Scope");
    b.fields.at(-1)!.updatedBy = ["UpdateScheduleGroup"];
    expect(() => generate(b, scoped)).toThrow(
      "Remove Scope from keyFields, because UpdateScheduleGroup can change it",
    );
  });
});

describe("a list whose order has no meaning", () => {
  const group = loadBlueprint(
    join(repo, `${awsInstalled}rds/db-subnet-group.json`),
  );
  const tags = loadBlueprint(join(repo, `${awsInstalled}rds/tags.json`));
  const code = (choices: object, blueprint = group) =>
    generate(blueprint, { ...listSpec, ...choices }, new Map([[tags.id, tags]]))
      .code;
  const subnets = { external: true, membersEvidence: "It sends every ID." };
  const unordered = { Subnets: "RDS returned the subnets in its own order." };
  const listSpec = {
    blueprint: group.id,
    deletes: false,
    fields: { Subnets: subnets },
  };

  it("is read in the order of the config only with evidence", () => {
    expect(code({})).not.toContain("inConfigOrder");
    const ordered = code({ unordered });
    expect(ordered).toContain("read: async (key, _context, params) =>");
    expect(ordered).toMatch(
      /return inConfigOrder\(\{[^]+\}, params, \["Subnets"\]\)/,
    );
    // Requests keep the order of the config.
    expect(ordered.match(/SubnetIds: params.Subnets\?.map/g)).toHaveLength(2);
    expect(() => code({ unordered: { Subnets: " " } })).toThrow();
  });

  it("has its public name, and can be inside an object", () => {
    const named = { Subnets: { ...subnets, name: "SubnetList" } };
    expect(code({ unordered, fields: named })).toContain(
      'params, ["SubnetList"])',
    );

    const b = structuredClone(group);
    const vpc = structuredClone(
      b.fields.find(({ name }) => name === "DBSubnetGroupDescription")!,
    );
    vpc.name = "Vpc";
    vpc.type = "object";
    vpc.fields = [{ ...structuredClone(vpc), name: "Zones" }];
    vpc.fields[0]!.type = "list<string>";
    delete vpc.fields[0]!.fields;
    b.fields.push(vpc);
    for (const call of b.calls) {
      const field = { path: "Vpc", field: "Vpc" };
      if (/^(Create|Modify)/.test(call.name)) call.sends.push(field);
      if (/^Describe/.test(call.name)) {
        call.returns.push({ path: "DBSubnetGroups[].Vpc", field: "Vpc" });
      }
    }
    const inside = { "Vpc.Zones": "They are a set." };
    expect(code({ unordered: inside }, b)).toContain('params, ["Vpc.Zones"])');

    vpc.type = "list<object>";
    expect(() =>
      code({ unordered: { "Vpc[].Zones": "They are a set." } }, b),
    ).toThrow("Remove Vpc[].Zones from unordered");
  });

  it("must be one that deploy compares with a read", () => {
    for (const path of ["SubnetList", "DBSubnetGroupName", "Tags"]) {
      expect(() => code({ unordered: { [path]: "A set." } })).toThrow(
        `Remove ${path} from unordered`,
      );
    }
    const fixed = loadBlueprint(
      join(repo, `${awsInstalled}eks/fargate-profile.json`),
    );
    const eksTags = loadBlueprint(join(repo, `${awsInstalled}eks/tags.json`));
    const decisions = JSON.parse(
      readFileSync(
        join(
          repo,
          "packages/aws/src/resources/eks/eks-fargate-profile.resource.json",
        ),
        "utf8",
      ),
    );
    expect(() =>
      generate(
        fixed,
        { ...decisions, unordered: { subnets: "A set." } },
        new Map([[eksTags.id, eksTags]]),
      ),
    ).toThrow("deploy doesn't compare it with a read");
  });
});

describe("a resource that has to go before another one", () => {
  const gateway = loadBlueprint(
    join(repo, `${awsInstalled}ec2/egress-only-internet-gateway.json`),
  );
  const ec2Tags = loadBlueprint(join(repo, `${awsInstalled}ec2/tag.json`));
  const types = resourceTypes(join(repo, "packages/aws"));
  const evidence =
    "AWS refuses to delete a VPC that has an egress-only internet gateway, as the user guide of Amazon VPC says.";
  const code = (blocksDeleteOf?: Record<string, string>, known = types) =>
    generate(
      gateway,
      {
        blueprint: gateway.id,
        deletes: false,
        replayToken: "ClientToken",
        newKeyEvidence: "A new token makes a new gateway.",
        omitRequests: ["DryRun", "EgressOnlyInternetGatewayIds"],
        fields: { VpcId: { external: true } },
        blocksDeleteOf,
      },
      new Map([[ec2Tags.id, ec2Tags]]),
      true,
      known,
    ).code;

  it("names the type, without an import of its service", () => {
    expect(code()).not.toContain("blocksDeleteOf");
    const named = code({ "aws/ec2/EC2Vpc": evidence });
    expect(named).toMatch(
      /blocksDeleteOf: \[\n    \/\/ AWS refuses [^]+?\n    "aws\/ec2\/EC2Vpc",\n  \],/,
    );
    expect(named).not.toContain("EC2Vpc }");
  });

  it("needs evidence, a type of the package, and a reference to it", () => {
    expect(() => code({ "aws/ec2/EC2Vpc": " " })).toThrow();
    expect(() => code({ "aws/ec2/Vpc": evidence })).toThrow(
      "aws/ec2/Vpc, which isn't the type of a resource in the package",
    );
    expect(() => code({ "aws/ec2/EC2Subnet": evidence })).toThrow(
      "Remove aws/ec2/EC2Subnet from blocksDeleteOf, because the blueprint has no input that refers to it",
    );
  });

  it("finds the blueprints of a class with another name", () => {
    expect(types.get("aws/s3/Bucket")).toContain("aws/s3/bucket");
    expect(types.get("aws/ec2/EC2Vpc")).toEqual(["aws/ec2/vpc"]);
  });
});

describe("what an AWS service does without a word", () => {
  const choose = (b: typeof scheduleGroup, choice: object = {}) =>
    generate(b, { ...groupSpec, ...choice }).code;
  const named = (b: typeof scheduleGroup, name: string) =>
    b.fields.find((field) => field.name === name)!;
  const called = (b: typeof scheduleGroup, name: string) =>
    b.calls.find((call) => call.name === name)!;

  /** Gives the group a field, which UpdateGroup changes if `mutable`. */
  function withField(field: object, mutable = true) {
    const b = structuredClone(scheduleGroup);
    const { requiredBy: _, createOnly: __, ...rest } = named(b, "Name");
    const updatedBy = mutable ? { updatedBy: ["UpdateGroup"] } : {};
    b.fields.push({ ...rest, name: "Config", ...updatedBy, ...field } as never);
    const send = { path: "Config", field: "Config" };
    called(b, "CreateScheduleGroup").sends.push(send);
    called(b, "GetScheduleGroup").returns.push(send);
    if (!mutable) return b;
    b.calls.push({
      ...structuredClone(called(b, "GetScheduleGroup")),
      name: "UpdateGroup",
      sends: [{ path: "Name", field: "Name" }, send],
    });
    b.operations
      .find((op) => op.name === "update")!
      .steps.push({ oneOfCalls: ["UpdateGroup"] });
    return b;
  }
  const required = { fields: { Config: { required: true } } };

  it("asks whether a delete finishes later", () => {
    const b = structuredClone(scheduleGroup);
    const remove = b.operations.find((op) => op.name === "delete")!;
    delete remove.steps[0]!.poll;
    named(b, "State").values = ["ACTIVE"];
    remove.notes = [];
    expect(choose(b)).not.toContain("context?.deleting");
    for (const state of ["DELETING", "PendingDeletion", "delete-failed"]) {
      named(b, "State").values = ["ACTIVE", state];
      expect(() => choose(b)).toThrow(
        `State can be ${state}. Set waitForDelete to true`,
      );
    }
    expect(choose(b, { waitForDelete: false })).not.toContain("deleting");
    const code = choose(b, { waitForDelete: true });
    expect(code).toContain("if (context?.deleting) {");
    expect(code).toContain('{"changing":[],"failed":["delete-failed"]}');

    named(b, "State").values = ["ACTIVE"];
    const note = { behaviour: "The delete is asynchronous.", claims: {} };
    remove.notes = [note as never];
    expect(() => choose(b)).toThrow("Set waitForDelete");

    remove.steps[0]!.poll = {
      call: "GetScheduleGroup",
      field: "State",
      succeedsWhen: { absent: true },
    };
    expect(() => choose(b, { waitForDelete: false })).toThrow(
      "Leave out waitForDelete",
    );
  });

  it("fails if a call answers with a list of failures", () => {
    const b = withField({});
    for (const name of [
      "CreateScheduleGroup",
      "UpdateGroup",
      "DeleteScheduleGroup",
    ]) {
      called(b, name).returns.push({ path: "Failures" } as never);
    }
    const code = choose(b, required);
    for (const name of ["CreateScheduleGroup", "UpdateGroup"]) {
      expect(code).toContain(`checkFailures("${name}", output.Failures);`);
    }
    // A failed delete is fine if the resource is already gone.
    expect(code).toMatch(
      /checkFailures\("DeleteScheduleGroup", output.Failures\);\s+\} catch \(error\) \{\s+await readOutput\(key\);\s+throw error;[^]+if \(ResourceNotFoundError.is\(error\)\) return;/,
    );

    // A list that the read returns too is a part of the group's state.
    const remove = called(b, "DeleteScheduleGroup");
    const check = 'checkFailures("DeleteScheduleGroup"';
    remove.returns = [{ path: "Failures", field: "Config" }];
    expect(choose(b, required)).not.toContain(check);
    b.fields.push({ ...named(b, "Arn"), name: "Failures" });
    remove.returns = [{ path: "Failures", field: "Failures" }];
    expect(choose(b, required)).toContain(check);
    // Some blueprints have only the members of the list's entries. One of them
    // can be the key, which the read returns too.
    remove.returns = [
      { path: "Failures[].Name", field: "Name" },
      { path: "Failures[].Reason" } as never,
    ];
    expect(choose(b, required)).toContain(`${check}, output.Failures);`);
  });

  it("refuses a create that can answer with a new ID and failures", () => {
    const b = structuredClone(scheduleGroup);
    b.identity.fields = ["Arn"];
    delete b.identity.lookups;
    for (const name of ["GetScheduleGroup", "DeleteScheduleGroup"]) {
      called(b, name).sends = [{ path: "Name", field: "Arn" }];
    }
    const create = called(b, "CreateScheduleGroup");
    create.returns = [{ path: "Arn", field: "Arn" }];
    const choice = { newKeyEvidence: "A conflict is an error." };
    expect(choose(b, choice)).toContain("Create did not return Arn");
    for (const path of ["FailedItems[]", "FailedItems[].Reason"]) {
      create.returns[1] = { path } as never;
      expect(() => choose(b, choice)).toThrow(
        "can make the resource and list what it failed for in FailedItems",
      );
    }
  });

  it("asks whether an update finishes later", () => {
    const b = withField({});
    const create = b.operations.find((op) => op.name === "create")!;
    delete create.steps[0]!.poll;
    named(b, "State").values = ["ACTIVE", "UPDATING"];
    expect(() => choose(b, required)).toThrow(
      "UpdateGroup can return before the service has finished. Set waitStates",
    );
    const waitStates = { State: ["UPDATING"] };
    expect(choose(b, { ...required, waitStates })).toContain("updated: true");

    // The poll of the create names a state that the update can cause too.
    named(b, "State").values = ["ACTIVE", "PENDING"];
    create.steps[0]!.poll = {
      call: "GetScheduleGroup",
      field: "State",
      succeedsWhen: ["ACTIVE"],
    };
    expect(choose(b, required)).toContain("updated: true");
  });

  it("asks whether a change waits for the maintenance window", () => {
    const b = withField({});
    const now = { path: "ApplyImmediately", text: "Apply now.", claims: {} };
    called(b, "UpdateGroup").sends.push(now as never);
    const omitRequests = [...groupSpec.omitRequests, "ApplyImmediately"];
    for (const choice of [required, { ...required, omitRequests }]) {
      expect(() => choose(b, choice)).toThrow("Set applyImmediately to true");
    }
    const atOnce = choose(b, { ...required, applyImmediately: true });
    expect(atOnce).toContain("ApplyImmediately: true");
    expect(atOnce).not.toContain("maintenance window");
    const later = choose(b, { ...required, applyImmediately: false });
    expect(later).toContain("ApplyImmediately: false");
    expect(later).toContain("A change can wait for the maintenance window.");
    expect(() => choose(scheduleGroup, { applyImmediately: true })).toThrow(
      "No call takes applyImmediately",
    );
  });

  it("reads the key before a create that overwrites or returns an existing resource", () => {
    const b = structuredClone(scheduleGroup);
    const create = b.operations.find((op) => op.name === "create")!;
    const race = {
      acceptCreateRace: {
        createEvidence: "The name is the whole key.",
        readEvidence: "Both calls accept only a name.",
      },
    };
    create.onCreateIfExists = {
      sameInput: "refused",
      differentInput: "refused",
    };
    expect(() => choose(b, race)).toThrow("Leave out acceptCreateRace");

    create.onCreateIfExists = { sameInput: "kept", differentInput: "changed" };
    expect(() => choose(b)).toThrow(
      /can adopt or change an existing resource. If .+ set acceptCreateRace/,
    );
    const code = choose(b, race);
    expect(code).toMatch(
      /const existing = await readOutput\(params\)[^]+Refusing to take over an existing[^]+createScheduleGroup\(createRequest/,
    );
    expect(code).toContain("requireCreateResult: true");
    expect(code.replace(/\s+\*?\s*/g, " ")).toContain(
      "If someone else creates it between the read and the create, deploy overwrites it or takes it over.",
    );
    create.readLag = { seconds: 45 } as never;
    expect(choose(b, race).replace(/\s+\*?\s*/g, " ")).toContain(
      "created in the last 45 seconds",
    );

    const lagging = { ...race, readLagsCreate: true };
    create.readLag = undefined;
    expect(choose(b, lagging).replace(/\s+\*?\s*/g, " ")).toContain(
      "created a short time before.",
    );
    create.readLag = { seconds: 45 } as never;
    expect(
      choose(b, { ...race, readLagSeconds: 60 }).replace(/\s+\*?\s*/g, " "),
    ).toContain("created in the last 60 seconds");

    // The read can't find a resource with another key.
    const lookup = { fields: ["State"], unique: true };
    b.identity.lookups = [lookup as never];
    expect(() => choose(b, race)).toThrow("another key and the same State");
    delete b.identity.lookups;
    create.onCreateIfExists.conflicts = ["The sources disagree."] as never;
    expect(() => choose(b, race)).toThrow(/change an existing resource\.$/);

    // The blueprint doesn't say what a repeated create does.
    create.onCreateIfExists = { differentInput: "refused" };
    create.notes = [];
    called(b, "CreateScheduleGroup").notes = [];
    expect(choose(b)).not.toContain("takes it over");
    expect(choose(b, race)).toContain("requireCreateResult: true");
    create.notes = [
      { behaviour: "It may be idempotent.", conflicts: ["S1, S2"] } as never,
    ];
    expect(() => choose(b)).toThrow("set acceptCreateRace.createEvidence");
    create.notes = [];

    delete create.onCreateIfExists;
    called(b, "CreateScheduleGroup").name = "PutScheduleGroup";
    create.steps[0]!.oneOfCalls = ["PutScheduleGroup"];
    expect(() => choose(b)).toThrow(
      /with an upsert. If .+ set acceptCreateRace/,
    );
    expect(choose(b, race)).toContain("Refusing to take over an existing");

    b.identity.fields = ["Arn"];
    for (const name of ["GetScheduleGroup", "DeleteScheduleGroup"]) {
      called(b, name).sends = [{ path: "Name", field: "Arn" }];
    }
    expect(() => choose(b, race)).toThrow(
      "needs a key that the config contains",
    );
  });

  it("refuses to overwrite a setting of a whole account, or to delete by creating", () => {
    const acceptCreateRace = { createEvidence: "One.", readEvidence: "Two." };
    const b = structuredClone(scheduleGroup);
    const create = b.operations.find((op) => op.name === "create")!;
    create.onCreateIfExists = { sameInput: "kept", differentInput: "changed" };
    const account: typeof b = JSON.parse(
      JSON.stringify(b).replaceAll('"Name"', '"AccountId"'),
    );
    expect(() => choose(account, { acceptCreateRace })).toThrow(
      "Cannot establish ownership of a shared setting",
    );
    b.operations.find((op) => op.name === "delete")!.steps = create.steps;
    expect(() => choose(b, { acceptCreateRace })).toThrow(
      "Cannot establish ownership with an upsert.",
    );
  });

  it("sends a new token if a create returns a resource only for a repeated token", () => {
    const b = structuredClone(scheduleGroup);
    const create = b.operations.find((op) => op.name === "create")!;
    const choice = {
      replayToken: "ClientToken",
      newKeyEvidence: "The reference lists a conflict error.",
      omitRequests: groupSpec.omitRequests.filter(
        (path) => path !== "ClientToken",
      ),
    };
    const answer = (statement: string, outcome: object = {}) => {
      create.onCreateIfExists = {
        sameInput: "kept",
        ...outcome,
        claims: { same: { statement, provider: ["S1"] } },
      } as never;
    };
    const token = "The same client token returns the first group.";
    answer(token);
    // The user chooses the key, so a read decides who owns the resource.
    expect(() => choose(b, choice)).toThrow(
      "replayToken needs a key that the service assigns",
    );

    b.identity.fields = ["Arn"];
    delete b.identity.lookups;
    for (const name of ["GetScheduleGroup", "DeleteScheduleGroup"]) {
      called(b, name).sends = [{ path: "Name", field: "Arn" }];
    }
    called(b, "CreateScheduleGroup").returns = [{ path: "Arn", field: "Arn" }];
    expect(() => choose(b)).toThrow(
      "only for a repeated ClientToken, set replayToken to ClientToken",
    );
    expect(choose(b, choice)).toMatch(
      /createRequest = [^;]+ClientToken: randomUUID\(\)/,
    );
    const { newKeyEvidence: _, ...unproven } = choice;
    expect(() => choose(b, unproven)).toThrow("newKeyEvidence");
    expect(() => choose(b, { ...choice, replayToken: "Name" })).toThrow(
      "CreateScheduleGroup has no idempotency token Name",
    );

    // The create might return an existing group for another reason.
    const other = "The blueprint doesn't say that CreateScheduleGroup keeps";
    answer("The same name returns the existing group.");
    expect(() => choose(b, choice)).toThrow(other);
    expect(() => choose(b)).toThrow(/change an existing resource\.$/);
    answer(token, { differentInput: "changed" });
    expect(() => choose(b, choice)).toThrow(other);
    answer(token);
    b.identity.conflicts = ["A name belongs to one group."] as never;
    expect(() => choose(b, choice)).toThrow(/change an existing resource\.$/);
  });

  it("requires evidence that a create with another verb makes a new resource", () => {
    const withVerb = (verb: string) => {
      const b = structuredClone(scheduleGroup);
      const create = b.operations.find((op) => op.name === "create")!;
      delete create.onCreateIfExists;
      b.identity.fields = ["Arn"];
      delete b.identity.lookups;
      for (const name of ["GetScheduleGroup", "DeleteScheduleGroup"]) {
        called(b, name).sends = [{ path: "Name", field: "Arn" }];
      }
      const call = called(b, "CreateScheduleGroup");
      call.returns = [{ path: "Arn", field: "Arn" }];
      call.name = `${verb}ScheduleGroup`;
      create.steps[0]!.oneOfCalls = [call.name];
      return b;
    };
    const newKeyEvidence = "Each call makes a group.";
    expect(() => choose(withVerb("Allocate"))).toThrow(
      "AllocateScheduleGroup might return or change an existing resource. Set newKeyEvidence",
    );
    expect(choose(withVerb("Allocate"), { newKeyEvidence })).toContain(
      "Create did not return Arn",
    );
    expect(() => choose(withVerb("Put"), { newKeyEvidence })).toThrow(
      "Cannot establish ownership with an upsert.",
    );
  });

  it("makes one of the creates that are for different kinds of a resource", () => {
    const b = structuredClone(scheduleGroup);
    const call = called(b, "CreateScheduleGroup");
    const copy = { path: "Source", field: "Source" };
    b.calls.push({
      ...structuredClone(call),
      name: "CopyScheduleGroup",
      sends: [...call.sends, copy],
    });
    b.fields.push({ ...named(b, "State"), name: "Source", role: "input" });
    const create = b.operations.find((op) => op.name === "create")!;
    create.steps = [
      { oneOfCalls: ["CreateScheduleGroup"], when: "the group is empty" },
      { oneOfCalls: ["CopyScheduleGroup"], when: "the group is a copy" },
    ];
    expect(() => choose(b)).toThrow(
      "set createCall to CreateScheduleGroup or CopyScheduleGroup",
    );
    const createCall = "CreateScheduleGroup";
    const code = choose(b, { createCall });
    expect(code).toContain(".createScheduleGroup(createRequest(params))");
    // The config can't contain what only the other create takes.
    expect(code).not.toContain("Source");

    // The name of the call doesn't say that it changes no other resource.
    b.identity.fields = ["Arn"];
    delete b.identity.lookups;
    for (const name of ["GetScheduleGroup", "DeleteScheduleGroup"]) {
      called(b, name).sends = [{ path: "Name", field: "Arn" }];
    }
    call.returns = [{ path: "Arn", field: "Arn" }];
    create.onCreateIfExists = {
      sameInput: "refused",
      differentInput: "refused",
    };
    expect(() => choose(b, { createCall })).toThrow(
      "creates this resource in several ways. Set newKeyEvidence",
    );
    const newKeyEvidence = "Each call makes a group.";
    expect(choose(b, { createCall, newKeyEvidence })).toContain(
      "Create did not return Arn",
    );

    // A create with a single step has a condition that the config might not meet.
    create.steps = [create.steps[0]!];
    expect(() => choose(b, { createCall, newKeyEvidence })).toThrow(
      "Expected a single create call.",
    );
  });

  it("requires evidence that a create with an assigned key never returns an existing resource", () => {
    const b = structuredClone(scheduleGroup);
    const create = b.operations.find((op) => op.name === "create")!;
    b.identity.fields = ["Arn"];
    delete b.identity.lookups;
    for (const name of ["GetScheduleGroup", "DeleteScheduleGroup"]) {
      called(b, name).sends = [{ path: "Name", field: "Arn" }];
    }
    called(b, "CreateScheduleGroup").returns = [{ path: "Arn", field: "Arn" }];
    delete create.onCreateIfExists;
    create.notes = [];
    called(b, "CreateScheduleGroup").notes = [];
    expect(() => choose(b)).toThrow(
      "existing resource with the same Name. Set newKeyEvidence",
    );
    const newKeyEvidence = "The reference lists a conflict error.";
    expect(choose(b, { newKeyEvidence })).toContain("output.Arn");
    create.onCreateIfExists = {
      sameInput: "refused",
      differentInput: "refused",
    };
    expect(choose(b)).toContain("output.Arn");
    delete create.onCreateIfExists;
    named(b, "Name").name = "Color";
    for (const call of b.calls) {
      for (const entry of [...call.sends, ...call.returns]) {
        if ("field" in entry && entry.field === "Name") entry.field = "Color";
      }
    }
    expect(choose(b)).toContain("output.Arn");
  });

  it("refuses to remove a field if it isn't known how to clear it", () => {
    const b = withField({});
    const choice = (config: object) => ({ fields: { Config: config } });
    const keep = { rejectClear: "Set another value." };
    expect(() => choose(b)).toThrow(
      "Specify required, clear, clearByOmission or rejectClear for Config",
    );
    const code = choose(b, choice(keep));
    expect(code).toMatch(/Config: \{[^}]+presence: "optional"/);
    const check = /rejectChange: (\([^]+?return undefined;\s+\}),\s+\}\)/.exec(
      code,
    )![1]!;
    const unknown = {};
    const rejectChange = new Function("isUnknownAfterApply", `return ${check}`)(
      (value: unknown) => value === unknown,
    );
    const change = (previous: object, desired: unknown, replace = false) =>
      rejectChange(previous, desired, { replace });
    expect(change({ Config: "a" }, {})).toBe("Set another value.");
    expect(change({ Config: "a" }, { Config: "b" })).toBeUndefined();
    expect(change({}, {})).toBeUndefined();
    expect(change({ Config: "a" }, undefined)).toBeUndefined();
    expect(change({ Config: "a" }, unknown)).toBeUndefined();
    expect(change({ Config: "a" }, {}, true)).toContain("would delete its");

    // After an interrupted update, the recorded params can lack a value that
    // the service has.
    const refusal = /if \("Config" in patch[^;]+;/;
    const update = code.slice(code.indexOf("update: async (key, patch"));
    expect(update.search(refusal)).toBeGreaterThan(0);
    expect(update.search(refusal)).toBeLessThan(update.indexOf("await"));
    const refuse = new Function("patch", "params", refusal.exec(update)![0]);
    const unset = { Config: undefined };
    expect(() => refuse(unset, {})).toThrow("Set another value.");
    expect(() => refuse({ Config: "a" }, { Config: "a" })).not.toThrow();
    expect(() => refuse({}, {})).not.toThrow();

    // The update is made only when Config changes, so it always has a value.
    const requires = structuredClone(b);
    named(requires, "Config").requiredBy = [{ call: "UpdateGroup" }] as never;
    expect(choose(requires, choice(keep))).toMatch(
      /presence: "optional"[^]+Config: params\.Config!/,
    );
    expect(choose(requires, choice({ clear: "" }))).toMatch(
      /presence: "optional"[^]+Config: params\.Config \?\? ""/,
    );
    const other = { ...named(requires, "Config"), name: "Color" };
    requires.fields.push({ ...other, requiredBy: undefined } as never);
    for (const name of ["CreateScheduleGroup", "UpdateGroup"]) {
      called(requires, name).sends.push({ path: "Color", field: "Color" });
    }
    expect(() => choose(requires, choice(keep))).toThrow(
      "Leave out rejectClear for Config",
    );

    const needless = "Leave out rejectClear for Config";
    for (const other of [{ required: true }, { clear: "" }, { default: "" }]) {
      expect(() => choose(b, choice({ ...keep, ...other }))).toThrow(needless);
    }
    called(b, "UpdateGroup").onOmittedFields = "removed";
    expect(() => choose(b, choice(keep))).toThrow(needless);
  });

  it("asks before a change replaces a resource that another blueprint's call could change", () => {
    const call = { blueprintId: "aws/scheduler/config", call: "PutConfig" };
    const b = withField({ updatedBy: [call] }, false);
    expect(() => choose(b)).toThrow(
      "Only PutConfig of aws/scheduler/config can change Config",
    );
    const field = (choice: object) => ({ fields: { Config: choice } });
    expect(choose(b, field({ replace: true }))).toContain("immutable: true");
    expect(choose(b, field({ rejectReplace: "Keep it." }))).toContain(
      'rejectReplace: () => "Keep it."',
    );
    const ordinary = withField({}, false);
    expect(choose(ordinary)).toContain("immutable: true");
    expect(() => choose(ordinary, field({ replace: true }))).toThrow(
      "Leave out replace for Config",
    );
  });

  it("asks whether an input is a secret if its name looks like one", () => {
    const withName = (name: string, field: object = {}) => {
      const b = withField(field, false);
      named(b, "Config").name = name;
      for (const call of b.calls) {
        for (const entry of [...call.sends, ...call.returns]) {
          if ("field" in entry && entry.field === "Config") entry.field = name;
        }
      }
      return b;
    };
    const choice = (name: string, isSecret: boolean) => ({
      secrets: { [name]: isSecret },
    });
    for (const name of [
      "AdminPassword",
      "clientSecret",
      "jwt_token",
      "Token",
    ]) {
      const b = withName(name);
      expect(() => choose(b)).toThrow(`${name} might be a secret`);
      expect(choose(b, choice(name, true))).toContain("sensitive: true");
      expect(choose(b, choice(name, false))).not.toContain("sensitive: true");
    }
    expect(choose(withName("Password", { sensitive: true }))).toContain(
      "sensitive: true",
    );
    const arn = { description: "The ARN of the secret." };
    for (const b of [
      withName("Color"),
      withName("metadataKey"),
      withName("Secret", arn),
    ]) {
      expect(choose(b)).not.toContain("sensitive: true");
    }
    expect(() => choose(withName("Color"), choice("Color", false))).toThrow(
      "Leave Color out of secrets",
    );
    expect(choose(withName("Color"), choice("Color", true))).toContain(
      "sensitive: true",
    );
    // The value is the password for the ARN, and not an ARN.
    const password = { description: "The password for the given ARN." };
    expect(() => choose(withName("TdePassword", password))).toThrow(
      "TdePassword might be a secret",
    );

    // Deploy can't protect a secret inside an object.
    const nested = withName("Login", {
      type: "object",
      fields: [{ ...named(scheduleGroup, "Name"), name: "Password" }],
    });
    expect(() => choose(nested)).toThrow(
      "Login.Password might be a secret, but the blueprint doesn't mark it as sensitive. In secrets,",
    );
    const login = named(nested, "Login");
    login.fields!.push({ ...login.fields![0]!, name: "User" });
    for (const member of login.fields!) delete member.requiredBy;
    expect(() => choose(nested, choice("Login.Password", true))).toThrow(
      "can't protect Login.Password, a secret inside an object. To leave out what the resource can't manage, add Login.Password to omitFields",
    );
    const code = choose(nested, { omitFields: ["Login.Password"] });
    expect(code).toMatch(/Login: \{[^]+User: v\./);
    expect(code).not.toMatch(/Password: v\./);

    // The name of User doesn't show a secret, so the author has to say it.
    const both = {
      omitFields: ["Login.Password"],
      ...choice("Login.User", true),
    };
    expect(() => choose(nested, both)).toThrow("can't protect Login.User");

    // A member without a known shape can repeat the password.
    login.fields!.push({ ...login.fields![1]!, name: "Steps", type: "json" });
    const omitted = { omitFields: ["Login.Password"] };
    expect(() => choose(nested, omitted)).toThrow(
      "Login.Steps might be a secret",
    );
    const documents = { "Login.Steps": "It can be any JSON." };
    expect(
      choose(nested, {
        ...omitted,
        ...choice("Login.Steps", false),
        documents,
      }),
    ).toContain("Steps:");

    // The author knows another secret, which the steps can repeat too.
    const user = { omitFields: ["Login.User"], ...choice("Login.User", true) };
    login.fields![0]!.name = "Color";
    expect(() => choose(nested, user)).toThrow("Login.Steps might be a secret");

    // Deploy writes the outputs and the key to the state too.
    const b = withName("Color");
    b.fields.push({
      name: "Pending",
      type: "object",
      role: "output",
      fields: [{ name: "AdminPassword", type: "string", role: "output" }],
    } as never);
    called(b, "GetScheduleGroup").returns.push({
      path: "Pending",
      field: "Pending",
    });
    const outputs = { outputs: ["Pending"] };
    expect(choose(b)).not.toContain("Pending");
    expect(() => choose(b, outputs)).toThrow(
      "Pending.AdminPassword might be a secret",
    );
    const answer = choice("Pending.AdminPassword", true);
    expect(() => choose(b, { ...outputs, ...answer })).toThrow(
      "Remove Pending from outputs, because deploy would write Pending.AdminPassword to the state",
    );
    const key = JSON.parse(
      JSON.stringify(withName("Color")).replaceAll('"Arn"', '"ApiKey"'),
    );
    key.identity.fields = ["ApiKey"];
    delete key.identity.lookups;
    delete named(key, "ApiKey").description;
    for (const name of ["GetScheduleGroup", "DeleteScheduleGroup"]) {
      called(key, name).sends = [{ path: "Name", field: "ApiKey" }];
    }
    expect(() => choose(key)).toThrow("ApiKey might be a secret");
  });

  it("asks before a change replaces a resource if the blueprint doesn't say how its call changes the field", () => {
    const b = withField({});
    b.fields.push({
      ...named(b, "Config"),
      name: "Zones",
      updatedBy: ["AddZone", "RemoveZone"],
    });
    const send = { path: "Zones", field: "Zones" };
    called(b, "CreateScheduleGroup").sends.push(send);
    const choice = (zones: object) => ({
      fields: { ...required.fields, Zones: zones },
    });
    expect(() => choose(b, required)).toThrow(
      "Only AddZone and RemoveZone can change Zones, so a change would replace",
    );
    expect(choose(b, choice({ replace: true }))).toMatch(
      /Zones: \{\s+propertyType: "param",\s+presence: "optional",\s+immutable: true/,
    );
    expect(choose(b, choice({ rejectReplace: "Keep the zones." }))).toContain(
      "Keep the zones.",
    );

    // The update that the resource makes for Config might clear the zones.
    const zones = named(b, "Zones") as { updatedBy: string[] };
    const update = called(b, "UpdateGroup") as { onOmittedFields?: string };
    zones.updatedBy = ["UpdateGroup"];
    expect(() => choose(b, required)).toThrow(
      "First check that UpdateGroup keeps Zones when a request leaves it out",
    );
    update.onOmittedFields = "removed";
    expect(() => choose(b, choice({ replace: true }))).toThrow(
      "UpdateGroup clears Zones",
    );
    delete update.onOmittedFields;
    zones.updatedBy = ["AddZone", "RemoveZone"];

    // The decisions could choose this call instead.
    const add = { ...called(b, "UpdateGroup"), name: "AddZone" };
    b.calls.push({ ...add, sends: [...add.sends, send] });
    b.operations
      .find((op) => op.name === "update")!
      .steps.push({ oneOfCalls: ["AddZone"], when: "the zones differ" });
    const updateCalls = ["UpdateGroup"];
    expect(() =>
      choose(b, { ...choice({ replace: true }), updateCalls }),
    ).toThrow("AddZone and RemoveZone can change it");
  });

  it("reads a field with another call if the main read doesn't return it", () => {
    const b = withField({});
    const main = called(b, "GetScheduleGroup");
    main.returns = main.returns.filter((entry) => entry.path !== "Config");
    const later = {
      ...structuredClone(main),
      name: "GetGroupConfig",
      returns: [{ path: "Settings.Config", field: "Config" }],
    };
    b.calls.push(later as never);
    b.operations
      .find((op) => op.name === "read")!
      .steps.push({ oneOfCalls: ["GetGroupConfig"] });
    const readCall = { ...required, readCall: "GetScheduleGroup" };
    expect(() => choose(b, readCall)).toThrow(
      "Read lacks Config. To read more, add GetGroupConfig to laterReadCalls",
    );
    const choice = (...laterReadCalls: string[]) => ({
      ...readCall,
      laterReadCalls,
    });
    const code = choose(b, choice("GetGroupConfig"));
    expect(code).toContain("Config: output.Settings?.Config");
    expect(code).toMatch(
      /return \{ \.\.\.key, \.\.\.readParams\(output\), \.\.\.\(await getGroupConfigRead\(key\)\)/,
    );
    // Deploy must not take a resource for missing because of this call.
    expect(code).toMatch(
      /getGroupConfigRead = [^]+?catch \(error\) \{\s+const known = [^\n]+\s+throw mapToStandardError\(error, \{ known \}\)/,
    );

    const withTags = structuredClone(b);
    const include = { path: "include", type: "list<enum>", values: ["TAGS"] };
    called(withTags, "GetGroupConfig").sends.push(include as never);
    expect(choose(withTags, choice("GetGroupConfig"))).toMatch(
      /getGroupConfigRequest = [^;]+include: \["TAGS" as const\]/,
    );

    expect(() => choose(b, choice("UpdateGroup"))).toThrow(
      "other calls of the read than UpdateGroup",
    );
    // A call can fail for some of the resources, and every read makes it.
    const step = b.operations.find((op) => op.name === "read")!.steps.at(-1)!;
    step.when = "Read the settings of a custom group.";
    expect(() => choose(b, readCall)).toThrow(
      "a condition for GetGroupConfig, so also set laterReadEvidence.GetGroupConfig",
    );
    expect(() => choose(b, choice("GetGroupConfig"))).toThrow(
      'has a condition for it: "Read the settings of a custom group." Remove GetGroupConfig from laterReadCalls, or set laterReadEvidence.GetGroupConfig',
    );
    const laterReadEvidence = { GetGroupConfig: "It answers for every group." };
    const proven = { ...choice("GetGroupConfig"), laterReadEvidence };
    expect(choose(b, proven)).toBe(code);

    // The evidence for one call says nothing about another one.
    b.fields.push({ ...named(b, "Config"), name: "Zones" });
    for (const name of ["CreateScheduleGroup", "UpdateGroup"]) {
      called(b, name).sends.push({ path: "Zones", field: "Zones" });
    }
    b.calls.push({
      ...structuredClone(later),
      name: "GetGroupZones",
      returns: [{ path: "Zones", field: "Zones" }],
    } as never);
    step.oneOfCalls.push("GetGroupZones");
    const two = {
      ...choice("GetGroupConfig", "GetGroupZones"),
      fields: { Config: { required: true }, Zones: { required: true } },
      laterReadEvidence,
    };
    expect(() => choose(b, two)).toThrow("set laterReadEvidence.GetGroupZones");
    b.calls.pop();
    b.fields.pop();
    for (const name of ["CreateScheduleGroup", "UpdateGroup"]) {
      called(b, name).sends.pop();
    }
    step.oneOfCalls.pop();
    delete step.when;
    expect(() => choose(b, proven)).toThrow(
      "Leave out laterReadEvidence.GetGroupConfig",
    );

    // Deploy can't wait for a state that only the later call returns.
    const state = { ...named(b, "State"), name: "ConfigStatus" };
    b.fields.push({ ...state, values: ["UPDATING", "ACTIVE"] });
    later.returns.push({ path: "Status", field: "ConfigStatus" });
    expect(() => choose(b, choice("GetGroupConfig"))).toThrow(
      "deploy can wait only for a state that GetScheduleGroup returns",
    );
    later.returns.pop();

    const both = choice("GetGroupConfig", "GetGroupConfig");
    expect(() => choose(b, both)).toThrow("Remove GetGroupConfig");
    later.sends = [];
    expect(() => choose(b, choice("GetGroupConfig"))).toThrow(
      "must take the full key",
    );
  });

  it("repeats a fixed field that the update takes", () => {
    const b = withField({});
    const kind = {
      ...named(b, "Config"),
      name: "Kind",
      updatedBy: undefined,
      requiredBy: [{ call: "UpdateGroup" }],
    };
    b.fields.push(kind as never);
    const send = { path: "Kind", field: "Kind" };
    for (const name of ["CreateScheduleGroup", "UpdateGroup"]) {
      called(b, name).sends.push(send);
    }
    const code = choose(b, required);
    expect(code).toMatch(
      /const updateRequest = [^;]+ScheduleGroupUpdateParams & Pick<\w+CreateParams, "Kind">[^;]+Kind: params.Kind/,
    );
    expect(code).toMatch(
      /Kind: \{[^}]+presence: "required",\s+immutable: true/,
    );
    const member = { ...kind, name: "Hue", updatedBy: ["UpdateGroup"] };
    Object.assign(named(b, "Kind"), { type: "object", fields: [member] });
    expect(() => choose(b, required)).toThrow("how to update Kind");
    Object.assign(named(b, "Kind"), { type: "string", fields: undefined });
    delete named(b, "Kind").requiredBy;
    expect(choose(b, required)).toMatch(
      /UpdateGroupInput => [^;]+Kind: params.Kind/,
    );
    // Without the field, a read or a delete could look in another place.
    for (const name of ["GetScheduleGroup", "DeleteScheduleGroup"]) {
      called(b, name).sends.push(send);
      const choice = { ...required, omitRequests: ["ClientToken", "Kind"] };
      expect(() => choose(b, choice)).toThrow(
        `UpdateGroup gets Kind, but ${name} can take it too`,
      );
      const proof = { keyOnlyEvidence: "The docs say so." };
      const fields = { ...required.fields, Kind: proof };
      expect(choose(b, { ...choice, fields })).toMatch(
        /UpdateGroupInput => [^;]+Kind: params.Kind/,
      );
      called(b, name).sends.pop();
      expect(() => choose(b, { ...required, fields })).toThrow(
        "Kind needs no keyOnlyEvidence",
      );
    }
    // A list doesn't ask for its filters, so nothing else would mention it.
    const read = b.operations.find((op) => op.name === "read")!;
    const list = b.operations.find((op) => op.name === "list")!;
    const steps = structuredClone(read.steps);
    read.steps = structuredClone(list.steps);
    const lister = called(b, "ListScheduleGroups");
    const { sends, returns } = structuredClone(lister);
    lister.sends.push(send);
    lister.returns.push({
      path: "ScheduleGroups[].Config",
      field: "Config",
    });
    expect(() => choose(b, required)).toThrow(
      "UpdateGroup gets Kind, but ListScheduleGroups can take it too",
    );
    Object.assign(lister, { sends, returns });
    read.steps = steps;
    // The client would drop a member that the update doesn't take.
    Object.assign(named(b, "Kind"), { type: "json" });
    expect(() => choose(b, required)).toThrow("how to update Kind");
    // A token of the create would be too old for an update.
    Object.assign(named(b, "Kind"), { type: "string", name: "KindToken" });
    send.field = "KindToken";
    expect(() => choose(b, required)).toThrow("how to update KindToken");
    for (const name of ["KindCondition", "KindBump"]) {
      named(b, send.field).name = name;
      send.field = name;
      expect(() => choose(b, required)).toThrow(`how to update ${name}`);
    }
  });

  it("doesn't compare a value that the read returns in the entries of a list", () => {
    const b = withField({});
    called(b, "GetScheduleGroup").returns = called(
      b,
      "GetScheduleGroup",
    ).returns.map((entry) =>
      entry.path === "Config"
        ? { path: "Members[].Config", field: "Config" }
        : entry,
    );
    expect(() => choose(b, required)).toThrow(
      "It returns Config in the entries of a list",
    );
    const fields = { Config: { required: true, writeOnly: true } };
    expect(choose(b, { fields })).not.toContain("Members");
  });

  describe("an object with a member that the resource can't manage", () => {
    const {
      requiredBy: _,
      createOnly: __,
      ...member
    } = named(scheduleGroup, "Name");
    const config = (port: object, others: object[] = [{}]) =>
      withField({
        type: "object",
        fields: [
          { ...member, name: "Port", ...port },
          ...others.map((other) => ({ ...member, name: "Path", ...other })),
        ],
      });
    const omit = (...omitFields: string[]) => ({ ...required, omitFields });

    it("leaves out only that member, and refuses it in the config", () => {
      for (const refused of [
        { acceptedBy: ["CreateScheduleGroup"] },
        { neverReturned: { claims: {} }, type: "binary" },
      ]) {
        const b = config(refused);
        expect(() => choose(b, required)).toThrow(
          "add Config.Port to omitFields",
        );
        const code = choose(b, omit("Config.Port"));
        expect(code).toContain('withoutOutputs(output.Config, ["Port"])');
        expect(code).toMatch(/Path: v\.optional/);
        expect(code).not.toMatch(/Port: v\./);
        const check = /v\.check\((\(value\).+?), "This resource/.exec(
          code,
        )![1]!;
        const accepts = new Function("value", `return (${check})(value)`);
        expect(accepts({ Path: "/" })).toBe(true);
        expect(accepts({ Port: "80" })).toBe(false);
      }
    });

    it("sends an object whose members the blueprint maps one by one", () => {
      const sends = (b: typeof scheduleGroup, name: string, to: object) => {
        const call = called(b, name);
        call.sends = call.sends.filter(
          (entry) => !("field" in entry && /^Config/.test(entry.field)),
        );
        for (const [member, path] of Object.entries(to)) {
          call.sends.push({ path, field: `Config${member}` });
        }
      };
      const create = "CreateScheduleGroup";
      const evidence = (membersEvidence?: string) => ({
        fields: { Config: { required: true, membersEvidence } },
      });
      const proof = evidence("UpdateGroup replaces the settings.");

      // The same members at the same place are the whole value.
      const b = config({});
      sends(b, create, { ".Port": "Input.Port", ".Path": "Input.Path" });
      expect(choose(b, required)).toContain("Input: params.Config,");

      sends(b, create, { ".Port": "Port", ".Path": "HostPath" });
      expect(choose(b, required)).toContain(
        "Port: params.Config?.Port, HostPath: params.Config?.Path",
      );
      expect(() => choose(b, proof)).toThrow("Leave out membersEvidence");

      sends(b, create, { ".Port": "Input.Port" });
      expect(() => choose(b, required)).toThrow(
        "CreateScheduleGroup does not send Config.Path",
      );
      expect(choose(b, omit("Config.Path"))).not.toMatch(/Path: v\./);

      // The update might only change the members that it gets.
      const patch = config({});
      sends(patch, "UpdateGroup", { ".Port": "New.Port", ".Path": "New.Path" });
      expect(() => choose(patch, required)).toThrow(
        "UpdateGroup might keep Config.Port, Config.Path when a request leaves it out",
      );
      expect(choose(patch, proof)).toContain("New: params.Config,");
      const requiredBy = [{ call: "UpdateGroup" }, { call: create }];
      for (const field of named(patch, "Config").fields!) {
        field.requiredBy = requiredBy as never;
      }
      expect(choose(patch, required)).toContain("New: params.Config,");

      // The config can't leave out a member that only the update requires.
      sends(patch, "UpdateGroup", { ".Port": "NewPort", ".Path": "NewPath" });
      const [port, path] = named(patch, "Config").fields!;
      port!.requiredBy = [{ call: "UpdateGroup" }] as never;
      delete path!.requiredBy;
      const code = choose(patch, proof);
      expect(code).toMatch(/Port: v\.string/);
      expect(code).toMatch(/Path: v\.optional/);

      called(patch, "UpdateGroup").onOmittedFields = "kept";
      expect(() => choose(patch, proof)).toThrow(
        "UpdateGroup keeps Config.Path when a request leaves it out",
      );

      const mixed = config({});
      called(mixed, create).sends.push({ path: "Port", field: "Config.Port" });
      expect(() => choose(mixed, required)).toThrow("sent as a whole");
    });

    it("asks whether a list of values replaces the entries", () => {
      const entries = (update: string) => {
        const b = config({});
        const list = named(b, "Config");
        Object.assign(list, { type: "list<object>" });
        list.fields = list.fields!.filter(({ name }) => name === "Path");
        list.fields[0]!.requiredBy = [{ call: update }] as never;
        list.updatedBy = [update];
        const call = called(b, "UpdateGroup");
        call.name = update;
        call.sends = call.sends.filter(({ path }) => path !== "Config");
        call.sends.push({ path: "Paths[]", field: "Config[].Path" });
        const op = b.operations.find(({ name }) => name === "update")!;
        op.steps.at(-1)!.oneOfCalls = [update];
        return b;
      };
      const b = entries("UpdateGroup");
      expect(() => choose(b, required)).toThrow(
        "UpdateGroup might keep Config[].Path",
      );
      const evidence = { required: true, membersEvidence: "It replaces them." };
      const proof = { fields: { Config: evidence } };
      const sent = "Paths: params.Config?.map((entry) => entry.Path)";
      expect(choose(b, proof)).toContain(sent);
      named(b, "Config").onOmittedEntries = { entries: "removed" };
      expect(choose(b, required)).toContain(sent);

      // The names say that the calls only add or remove entries.
      for (const name of ["AssignPaths", "UnassignPaths"]) {
        expect(() => choose(entries(name), proof)).toThrow(
          `${name} changes only a part of Config`,
        );
      }
    });

    it("compares a list whose members the read returns one by one", () => {
      const b = config({ role: "output" });
      Object.assign(named(b, "Config"), { type: "list<object>" });
      const read = called(b, "GetScheduleGroup");
      const returns = read.returns.filter((entry) => entry.path !== "Config");
      const path = { path: "Config[].Path", field: "Config[].Path" };
      const port = { path: "Config[].Port", field: "Config[].Port" };
      read.returns = [...returns, path, port];
      const compared = 'withoutOutputs(output.Config, ["[].Port"])';
      expect(choose(b, required)).toContain(compared);
      read.returns = [...returns, path];
      expect(choose(b, required)).toContain(compared);
      read.returns = [...returns, port];
      expect(() => choose(b, required)).toThrow("Read lacks Config");
    });

    it("refuses a member that can't be removed once it is set", () => {
      const b = config({ cannotClear: {} });
      expect(() => choose(b, required)).toThrow(
        "No call removes Config.Port once it is set. To leave out what the resource can't manage, add Config.Port to omitFields",
      );
      expect(choose(b, omit("Config.Port"))).not.toMatch(/Port: v\./);
      const requiredBy = [{ call: "CreateScheduleGroup" }];
      expect(choose(config({ cannotClear: {}, requiredBy }), required)).toMatch(
        /Port: v\./,
      );
    });

    it("leaves out nothing else", () => {
      const port = { acceptedBy: ["CreateScheduleGroup"] };
      expect(() => choose(config(port), omit("Config.Path"))).toThrow(
        "Remove Config.Path",
      );
      expect(() => choose(config(port), omit("Config.Other"))).toThrow(
        "Unknown field Config.Other",
      );
      const requiredBy = [{ call: "CreateScheduleGroup" }];
      const needed = config({ ...port, requiredBy });
      expect(() => choose(needed, omit("Config.Port"))).toThrow(
        "CreateScheduleGroup requires Config.Port",
      );
    });

    it("leaves out the object if it needs the member", () => {
      const requiredBy = [{ call: "CreateScheduleGroup" }];
      const port = { acceptedBy: ["CreateScheduleGroup"] };
      for (const b of [config({ ...port, requiredBy }), config(port, [])]) {
        expect(() => choose(b, required)).toThrow("add Config to omitFields");
        expect(choose(b, { omitFields: ["Config"] })).not.toContain("Config");
        named(b, "Config").requiredBy = requiredBy as never;
        expect(() => choose(b)).toThrow("but CreateScheduleGroup requires");
      }
    });

    it("asks whether an update keeps an object that is left out", () => {
      const b = config({ acceptedBy: ["CreateScheduleGroup"] }, []);
      const update = called(b, "UpdateGroup");
      b.fields.push({ ...member, name: "Size", updatedBy: ["UpdateGroup"] });
      for (const name of ["CreateScheduleGroup", "UpdateGroup"]) {
        called(b, name).sends.push({ path: "Size", field: "Size" });
      }
      called(b, "GetScheduleGroup").returns.push({
        path: "Size",
        field: "Size",
      });
      const omitted = {
        omitFields: ["Config"],
        fields: { Size: { required: true } },
      };
      const proven = {
        ...omitted,
        omitEvidence: { Config: "UpdateGroup keeps it." },
      };
      expect(() => choose(b, omitted)).toThrow("UpdateGroup might remove");
      expect(choose(b, proven)).not.toContain("Config");
      update.onOmittedFields = "kept";
      expect(choose(b, omitted)).not.toContain("Config");
      expect(() => choose(b, proven)).toThrow("Leave out omitEvidence.Config");
      update.onOmittedFields = "removed";
      expect(() => choose(b, proven)).toThrow("UpdateGroup removes Config");
    });

    describe("sends back what the config leaves out", () => {
      const sized = (extra: object = {}) => {
        const updatedBy = ["UpdateGroup"];
        const b = config({ updatedBy }, [{ updatedBy }]);
        for (const name of ["Size", "Color"]) {
          const returnedBy = ["GetScheduleGroup"];
          const own = name === "Size" ? extra : {};
          const field = { ...member, name, updatedBy, returnedBy, ...own };
          b.fields.push(field as never);
          const at = { path: name, field: name };
          for (const call of ["CreateScheduleGroup", "UpdateGroup"]) {
            called(b, call).sends.push(at);
          }
          called(b, "GetScheduleGroup").returns.push(at);
        }
        return b;
      };
      const reject = { rejectClear: "AWS can't remove it." };
      const choices = {
        fields: { Config: { required: true }, Size: reject, Color: reject },
      };
      const sentBack = (code: string) =>
        /unsetSettings\(\s*patch,\s*params,\s*readParams\(current\),\s*([^]*?),?\s*\);/
          .exec(code)?.[1]!
          .replace(/\s+/g, "");

      it("reads the resource first", () => {
        const code = choose(sized(), choices);
        expect(sentBack(code)).toBe('["Size","Color"]');
        expect(code).toMatch(
          /updateRequest\(key, \{ \.\.\.params, \.\.\.unset \}\)/,
        );
        expect(code).toContain(
          "explainUnsetSettings(mapToStandardError(error), unset)",
        );
        expect(code).not.toContain("An update might remove");
      });

      it("doesn't if the update keeps it", () => {
        const b = sized();
        called(b, "UpdateGroup").onOmittedFields = "kept";
        expect(choose(b, choices)).not.toContain("unsetSettings");
      });

      it("leaves out a setting when the one that it depends on changes", () => {
        const config = (Size: object) => ({
          fields: { ...choices.fields, Size: { ...reject, ...Size } },
        });
        expect(
          sentBack(choose(sized(), config({ sentBackWith: "Color" }))),
        ).toBe('["Size","Color"],[],{"Size":["Color",null]}');
        expect(() =>
          choose(sized(), config({ sentBackWith: "Shape" })),
        ).toThrow("Shape is none");
        const b = sized();
        called(b, "UpdateGroup").onOmittedFields = "kept";
        expect(() => choose(b, config({ sentBackWith: "Color" }))).toThrow(
          "Remove sentBackWith from fields.Size",
        );
      });

      it("allows refuseLoss only for Cloudflare", () => {
        const Size = { default: "S", clear: "S", refuseLoss: true };
        expect(() =>
          choose(sized(), { fields: { ...choices.fields, Size } }),
        ).toThrow("refuseLoss of fields.Size works only for Cloudflare");
      });

      it("leaves a setting with a default to the plan", () => {
        const code = choose(sized(), {
          fields: { ...choices.fields, Size: { default: "S", clear: "S" } },
        });
        expect(sentBack(code)).toBe('["Color"]');
      });

      it.each([
        ["isn't known to be read", { returnedBy: undefined }],
        ["has a part that no read returns", { neverReturned: { claims: {} } }],
      ])("never sends back what %s", (_, extra) => {
        const code = choose(sized(extra), choices);
        expect(sentBack(code)).toBe('["Color"]');
        expect(code.replace(/\s*\n \* /g, " ")).toContain(
          "An update might remove a value that someone sets outside deploy for Size",
        );
      });

      it("never sends back a value without a part that the resource can't manage", () => {
        const withParts = (sent: string[], choice: object = {}) => {
          const parts = {
            updatedBy: ["UpdateGroup"],
            returnedBy: ["GetScheduleGroup"],
          };
          const b = sized({
            type: "object",
            fields: [
              { ...member, ...parts, name: "Width" },
              // The blueprint doesn't give the shape of this one.
              { ...member, ...parts, name: "Tool", type: "json" },
            ],
          });
          const call = called(b, "UpdateGroup");
          call.sends = [
            ...call.sends.filter(({ path }) => path !== "Size"),
            ...sent.map((field) => ({ path: field, field })),
          ];
          const Size = { ...reject, ...choice };
          return choose(b, {
            fields: { ...choices.fields, Size },
            omitFields: ["Size.Tool"],
          });
        };
        expect(sentBack(withParts(["Size"]))).toBe('["Color"]');
        const replaced = { membersEvidence: "It replaces Size." };
        const all = ["Size.Width", "Size.Tool"];
        expect(sentBack(withParts(all, replaced))).toBe('["Color"]');
        // The update doesn't take the part, so it can't lose it.
        expect(sentBack(withParts(["Size.Width"], replaced))).toBe(
          '["Size","Color"]',
        );
      });

      it("never sends back a secret", () => {
        const code = choose(sized({ sensitive: true }), choices);
        expect(sentBack(code)).toBe('["Color"]');
      });

      it("sends back a setting only with the values of another one that AWS accepts", () => {
        const acceptedWhen = { field: "Color", is: ["red"], claims: {} };
        const code = choose(sized({ acceptedWhen }), choices);
        expect(sentBack(code)).toBe(
          '["Size","Color"],[],{"Size":["Color",["red"]]}',
        );
      });

      it("takes the config's choice of two settings", () => {
        const exclusive: [string, string][] = [["Size", "Color"]];
        const code = choose(sized(), { ...choices, exclusive });
        expect(sentBack(code)).toBe('["Size","Color"],[["Size","Color"]]');
        expect(() =>
          choose(sized(), { ...choices, exclusive: [["Size", "Config"]] }),
        ).not.toThrow();
        expect(() =>
          choose(sized(), { ...choices, exclusive: [["Size", "Shape"]] }),
        ).toThrow("Remove Size and Shape from exclusive");
      });

      it("leaves out the empty members of a read", () => {
        const emptyWhenUnset = { Config: "Each read returns them." };
        const code = choose(sized(), { ...choices, emptyWhenUnset });
        expect(code).toContain("Config: withoutEmpty(output.Config)");
        expect(() =>
          choose(sized(), { ...choices, emptyWhenUnset: { Size: "No." } }),
        ).toThrow("Remove Size from emptyWhenUnset");
      });

      it("leaves out a setting for a reason", () => {
        const notSentBack = "AWS refuses it.";
        const size = { ...reject, notSentBack };
        const code = choose(sized(), {
          fields: { ...choices.fields, Size: size },
        });
        expect(sentBack(code)).toBe('["Color"]');
        const config = { required: true as const, notSentBack };
        expect(() =>
          choose(sized(), { fields: { ...choices.fields, Config: config } }),
        ).toThrow("Remove notSentBack from fields.Config");
      });
    });

    describe("sends back an object that is left out", () => {
      const sendBack = { Config: "The docs say that the read returns it." };
      const choices = {
        omitFields: ["Config"],
        sendBack,
        fields: { Size: { required: true } },
      };
      const sized = (port: object = {}) => {
        const updatedBy = ["UpdateGroup"];
        const b = config({ sensitive: true, updatedBy, ...port }, [
          { updatedBy },
        ]);
        b.fields.push({ ...member, name: "Size", updatedBy: ["UpdateGroup"] });
        const size = { path: "Size", field: "Size" };
        for (const name of ["CreateScheduleGroup", "UpdateGroup"]) {
          called(b, name).sends.push(size);
        }
        called(b, "GetScheduleGroup").returns.push(size);
        return b;
      };

      it("reads it before the update, and hides it in errors", () => {
        const b = sized();
        // Also if the update is known to remove it.
        called(b, "UpdateGroup").onOmittedFields = "removed";
        const code = choose(b, choices);
        expect(code).toContain("Config: output.Config");
        expect(code).toMatch(
          /const current = await readOutput\(key\);[^}]*updateRequest\(key, params, current\)/,
        );
        expect(code).toMatch(
          /hideSentBack\(mapToStandardError\(error\), \[\s*current\.Config/,
        );
        expect(code).not.toMatch(/Config: v\./);
        const readParams = /const readParams[^]*?\n\}\);/.exec(code)![0];
        expect(readParams).not.toContain("Config");
      });

      it("refuses a read that doesn't return all of it", () => {
        const hidden = sized({ returnedBy: [] });
        expect(() => choose(hidden, choices)).toThrow(
          "GetScheduleGroup doesn't return Config.Port",
        );
      });

      it("asks the read for a part that it leaves out by default", () => {
        const b = sized();
        const read = called(b, "GetScheduleGroup");
        const option = (path: string) => {
          named(b, "Config").omittedFromResponseWhen =
            `The request doesn't ask for it with ${path}.`;
          read.sends.push({ path, type: "boolean" } as never);
        };
        option("ShowConfig");
        expect(choose(b, choices)).toMatch(
          /readRequest = [^;]+ShowConfig: true/,
        );
        read.sends.pop();
        option("Detailed");
        expect(() =>
          choose(b, { ...choices, omitRequests: ["ClientToken", "Detailed"] }),
        ).toThrow("might return Config only with Detailed");
      });

      it("refuses another form than the update takes", () => {
        const b = sized();
        const read = called(b, "GetScheduleGroup");
        read.returns = read.returns.flatMap((entry) =>
          "field" in entry && entry.field === "Config"
            ? [
                { path: "Config.ListenPort", field: "Config.Port" },
                { path: "Config.Path", field: "Config.Path" },
              ]
            : [entry],
        );
        expect(() => choose(b, choices)).toThrow("in another form");
      });

      it("needs the field in omitFields", () => {
        expect(() =>
          choose(sized(), { ...choices, omitFields: ["Config.Port"] }),
        ).toThrow("sendBack.Config needs the whole field in omitFields");
      });
    });
  });
});
