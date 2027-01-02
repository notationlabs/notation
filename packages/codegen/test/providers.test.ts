import { describe, expect, it } from "vitest";
import type { Blueprint, Call } from "../src/blueprint.ts";
import { generate } from "../src/draft.ts";

const field = (
  name: string,
  role: "input" | "output",
  type: string,
  more = {},
) => ({ name, role, type, description: `The ${name}.`, notes: [], ...more });
const map = (path: string, more = {}) => ({
  path,
  field: path.replace(/^(\$|input)\.?/, ""),
  ...more,
});
const operation = (name: string, call: string) => ({
  name,
  steps: [{ oneOfCalls: [call] }],
  notes: [],
});

/** A blueprint with the parts that the generator reads. */
const blueprint = (parts: object) =>
  ({
    version: "0.1.0",
    referencedResources: [],
    errors: [],
    ...parts,
  }) as unknown as Blueprint;

const base = "/repos/{owner}/{repo}/milestones";
const calls = {
  create: `POST ${base}`,
  read: `GET ${base}/{number}`,
  update: `PATCH ${base}/{number}`,
  delete: `DELETE ${base}/{number}`,
};
const repo = [map("owner"), map("repo")];
const milestone = blueprint({
  id: "github/issues/milestone",
  errors: [
    { kind: "not found", status: 404, calls: [calls.read, calls.delete] },
  ],
  provider: "GitHub",
  service: "Issues",
  name: "Milestone",
  summary: "A milestone of a repository.",
  identity: { fields: ["number", "owner", "repo"], notes: [] },
  fields: [
    field("owner", "input", "string"),
    field("repo", "input", "string"),
    field("number", "output", "integer"),
    field("title", "input", "string", {
      requiredBy: [{ call: calls.create }],
      updatedBy: [calls.update],
    }),
  ],
  calls: [
    {
      name: calls.create,
      clientFunction: "createMilestone",
      sends: [...repo, map("title")],
      returns: [map("number"), map("title")],
    },
    {
      name: calls.read,
      clientFunction: "getMilestone",
      sends: [...repo, map("number")],
      returns: [map("number"), map("title")],
    },
    {
      name: calls.update,
      clientFunction: "updateMilestone",
      onOmittedFields: "kept",
      sends: [...repo, map("number"), map("title")],
      returns: [map("number"), map("title")],
    },
    {
      name: calls.delete,
      clientFunction: "deleteMilestone",
      sends: [...repo, map("number")],
      returns: [],
    },
  ],
  operations: Object.entries(calls).map(([name, call]) =>
    operation(name, call),
  ),
});

const team = blueprint({
  id: "linear/teams/team",
  errors: [{ kind: "not found", calls: ["Query.team", "Mutation.teamDelete"] }],
  provider: "Linear",
  service: "Teams",
  name: "Team",
  summary: "A team.",
  identity: { fields: ["id"], notes: [] },
  fields: [
    field("id", "output", "string"),
    field("name", "input", "string", {
      requiredBy: [{ call: "Mutation.teamCreate" }],
      updatedBy: ["Mutation.teamUpdate"],
    }),
  ],
  calls: [
    {
      name: "Mutation.teamCreate",
      sends: [map("input.name")],
      returns: [{ path: "team.id", field: "id" }],
    },
    { name: "Query.team", sends: [map("id")], returns: [map("name")] },
    {
      name: "Mutation.teamUpdate",
      sends: [map("id"), map("input.name")],
      returns: [],
    },
    { name: "Mutation.teamDelete", sends: [map("id")], returns: [] },
  ],
  operations: [
    operation("create", "Mutation.teamCreate"),
    operation("read", "Query.team"),
    operation("update", "Mutation.teamUpdate"),
    operation("delete", "Mutation.teamDelete"),
  ],
});

const withCall = (source: Blueprint, name: string, change: Partial<Call>) => {
  const copy = structuredClone(source);
  Object.assign(
    copy.calls.find((call) => call.name === name)!,
    change,
  );
  return copy;
};

/** A volume that only the connection of its project returns. */
const volume = blueprint({
  id: "railway/storage/volume",
  provider: "Railway",
  service: "Storage",
  name: "Volume",
  summary: "A volume.",
  identity: { fields: ["projectId", "id"], notes: [] },
  fields: [
    field("projectId", "input", "string", {
      requiredBy: [{ call: "Mutation.volumeCreate" }],
    }),
    field("region", "input", "string"),
    field("name", "input", "string", { updatedBy: ["Mutation.volumeUpdate"] }),
    field("id", "output", "string"),
    field("deletedAt", "output", "string"),
  ],
  calls: [
    {
      name: "Mutation.volumeCreate",
      sends: [map("input.projectId"), map("input.region")],
      returns: [map("id")],
    },
    {
      name: "Query.project",
      sends: [{ path: "id", field: "projectId" }],
      returns: [
        { path: "volumes.pageInfo.hasNextPage" },
        { path: "volumes.pageInfo.endCursor" },
        ...["id", "projectId", "deletedAt"].map((name) => ({
          path: `volumes.edges[].node.${name}`,
          field: name,
        })),
      ],
    },
    {
      name: "Mutation.volumeUpdate",
      sends: [map("id"), map("input.name")],
      returns: [],
    },
    { name: "Mutation.volumeDelete", sends: [map("id")], returns: [] },
  ],
  operations: [
    operation("create", "Mutation.volumeCreate"),
    operation("list", "Query.project"),
    operation("update", "Mutation.volumeUpdate"),
    operation("delete", "Mutation.volumeDelete"),
  ],
});
const volumeDecisions = {
  blueprint: volume.id,
  deletes: "the files on the volume",
  omitRequests: ["input.name"],
};

describe("a provider without a layout of its own", () => {
  it("uses its Blueprints package and the shared error mapper", () => {
    const { code, path } = generate(milestone, {
      blueprint: milestone.id,
      deletes: false,
    });
    expect(path).toBe("src/resources/issues/issues-milestone.ts");
    expect(code).toContain('from "@notation/blueprints-github/issues"');
    expect(code).toContain('import { issues } from "src/api/issues"');
    expect(code).toMatch(
      /import \{[^}]*mapToStandardError[^}]*\} from "@notation\/resource"/,
    );
    expect(code).not.toContain("src/api/errors");
    expect(code).toContain('type: "github/issues/IssuesMilestone"');
    expect(code).toContain('provider: "@notation/github/resources"');
    expect(code).toContain("Number: output.number");
    expect(code).toContain("Title: output.title");
  });

  it("asks what a 404 means if the blueprint doesn't say", () => {
    const silent = { ...milestone, errors: [] };
    const decisions = { blueprint: milestone.id, deletes: false as const };
    expect(() => generate(silent, decisions)).toThrow("Set notFoundEvidence");
    const { code } = generate(silent, {
      ...decisions,
      notFoundEvidence: "The docs say so.",
    });
    expect(code).toContain("status === 404");
    const strict = generate(silent, { ...decisions, notFoundEvidence: false });
    expect(strict.code).not.toContain("404");
    expect(() =>
      generate(milestone, { ...decisions, notFoundEvidence: false }),
    ).toThrow("Remove notFoundEvidence");
    // The delete looks for the resource before it gives up.
    expect(strict.code).toContain("const existing = await readOutput(key)");
  });

  it("looks for the parent after a 404 that the blueprint doesn't explain", () => {
    const silent = { ...milestone, errors: [] };
    const list = "GET /repos/{owner}/{repo}/milestones";
    const source = {
      ...silent,
      calls: [
        ...silent.calls.filter(({ name }) => name !== list),
        {
          name: list,
          clientFunction: "listAll",
          sends: [...repo],
          returns: [],
        },
      ],
    } as unknown as typeof milestone;
    const decisions = {
      blueprint: milestone.id,
      deletes: false as const,
      notFoundEvidence: false as const,
    };
    const { code } = generate(source, { ...decisions, parentCall: list });
    expect(code).toMatch(
      /status !== 404\) \{\s+throw [^}]+\}\);\s+\}[^}]+\.listAll\(\{ "owner": key\.Owner, "repo": key\.Repo \}\)\.catch/,
    );
    // A list of the owner says nothing about the repository.
    const owner = { name: "GET /{owner}", clientFunction: "listOwner" };
    source.calls.push({ ...owner, sends: [repo[0]], returns: [] } as never);
    for (const parentCall of [
      calls.read,
      calls.delete,
      owner.name,
      "GET /unknown",
    ]) {
      expect(() => generate(source, { ...decisions, parentCall })).toThrow(
        "parentCall needs",
      );
    }
  });

  it("doesn't read a field that the decisions say deploy can't compare", () => {
    const { code } = generate(milestone, {
      blueprint: milestone.id,
      deletes: false,
      fields: { title: { writeOnly: true } },
    });
    expect(code.split("readParams = ")[1]!.split("});")[0]).not.toContain(
      "Title",
    );
  });

  it("sends a fixed value that the resource has no field for", () => {
    const source = withCall(milestone, calls.delete, {
      sends: [map("number"), { path: "force", type: "boolean" }],
    } as Partial<Call>);
    const { code } = generate(source, {
      blueprint: source.id,
      deletes: false,
      sendValues: [
        { call: calls.delete, path: "force", value: true, evidence: "Docs." },
      ],
    });
    expect(code).toMatch(/deleteRequest = [^;]*force: true/);
  });

  it("updates without the version that the service could compare", () => {
    const source = withCall(milestone, calls.update, {
      sends: [
        ...milestone.calls.find(({ name }) => name === calls.update)!.sends,
        { path: "current_version", field: "version" },
      ],
      onOmittedFields: "removed",
    } as Partial<Call>);
    source.fields.push({
      ...field("version", "output", "string"),
      precondition: { calls: [calls.update] },
    } as never);
    const { code } = generate(source, {
      blueprint: source.id,
      deletes: false,
      omitRequests: ["current_version"],
    });
    expect(code).not.toContain("current_version");
  });

  it("expects null for an unset input that the read can return as null", () => {
    const source = structuredClone(milestone);
    delete source.fields.find(({ name }) => name === "title")!.requiredBy;
    const read = source.calls.find(({ name }) => name === calls.read)!;
    Object.assign(read.returns[1]!, { nullWhen: "the title isn't set" });
    const decisions = {
      blueprint: source.id,
      deletes: false as const,
      fields: { title: { clear: "" } },
    };
    const { code } = generate(source, structuredClone(decisions));
    expect(code).toContain("default: null");
    expect(code).toContain("title: params.Title ?? undefined");
    // This text only says that the API model has the type.
    Object.assign(read.returns[1]!, {
      nullWhen: "the value isn't set, which the API model allows",
    });
    expect(generate(source, decisions).code).not.toContain("default: null");
  });

  it("reads a resource from the connection of its parent", () => {
    const { code } = generate(volume, volumeDecisions);
    expect(code).toMatch(
      /import \{[^}]*findEntry[^}]*\} from "@notation\/resource"/,
    );
    expect(code).toContain("entries: page.volumes?.edges");
    expect(code).toContain("more: page.volumes?.pageInfo?.hasNextPage");
    expect(code).toContain("[entry.node?.projectId, entry.node?.id]");
    expect(code).toContain("output.node?.deletedAt != null");
    // The list settles whether a failed delete left the resource.
    expect(code).toMatch(
      /volumeDelete\([^]*catch \(error\)[^]*readOutput\(key\)[^]*if \(!existing\) return;/,
    );
    expect(code).not.toContain("update:");
  });

  it("reads every page of a connection", () => {
    const paged = withCall(volume, "Query.project", {
      pageParameter: "after",
      sends: [
        { path: "id", field: "projectId" },
        { path: "after" },
        { path: "first" },
      ],
    } as Partial<Call>);
    const { code } = generate(paged, volumeDecisions);
    expect(code).toContain("findEntry(async (token)");
    expect(code).toContain("after: token");
    expect(code).toContain(
      "next: page.volumes?.pageInfo?.hasNextPage !== false ? page.volumes?.pageInfo?.endCursor : undefined",
    );
  });

  /** The volume, with an identity of only its ID and a call that reads it. */
  const withRead = () => {
    const source = structuredClone(volume);
    source.identity.fields = ["id"];
    source.calls.push({
      name: "Query.volume",
      sends: [map("id")],
      returns: [map("id")],
    } as never);
    source.operations.push(operation("read", "Query.volume") as never);
    return source;
  };

  it("finds a resource in the list of its parent in place of its own read", () => {
    const source = withRead();
    // The read has no error that says that the volume is missing.
    expect(() => generate(source, volumeDecisions)).toThrow(
      'no "not found" error for Query.volume',
    );
    const { code } = generate(source, {
      ...volumeDecisions,
      keyFields: ["projectId"],
      readCall: "Query.project",
    });
    expect(code).toMatch(
      /VolumeKey = \{\s*ProjectId: string;\s*VolumeId: string;/,
    );
    expect(code).toContain("findEntry(async ()");
    expect(code).not.toContain(".volume(");
  });

  it("trusts the evidence over a 404 that the blueprint can't explain", () => {
    const vague = structuredClone(milestone);
    Object.assign(vague.errors[0]!, { kind: "unknown" });
    const decisions = { blueprint: vague.id, deletes: false as const };
    const first = (code: string) =>
      code.includes("const known = errorMetadata(error)?.status === 404 ?");
    const proven = { ...decisions, notFoundEvidence: "A 404 means only that." };
    expect(first(generate(vague, proven).code)).toBe(true);
    const distrusted = { ...decisions, notFoundEvidence: false as const };
    expect(first(generate(vague, distrusted).code)).toBe(false);
  });

  it("doesn't take a 404 of a GraphQL API for a missing resource", () => {
    const { code } = generate(volume, volumeDecisions);
    expect(code).not.toContain("404");
    expect(code).toContain(
      "throw mapToStandardError(error, { known: matchError(error, storage.project) });",
    );
  });

  it("asks whether a list without a filter for a field is complete", () => {
    const filtered = withCall(volume, "Query.project", {
      sends: [
        { path: "id", field: "projectId" },
        { path: "name", field: "name" },
      ],
    } as Partial<Call>);
    const decisions = {
      ...volumeDecisions,
      omitRequests: [...volumeDecisions.omitRequests, "name"],
    };
    expect(() => generate(filtered, decisions)).toThrow("set completeList");
    const completeList = "The list has the volumes of every name.";
    expect(generate(filtered, { ...decisions, completeList }).code).toContain(
      "findEntry(",
    );
  });

  it("takes a parent that only the create returns into the key", () => {
    const source = withCall(volume, "Mutation.volumeCreate", {
      sends: [map("input.region")],
      returns: [map("id"), map("projectId")],
    } as Partial<Call>);
    delete source.fields[0]!.requiredBy;
    const { code } = generate(source, volumeDecisions);
    expect(code).toMatch(
      /ProjectId: \{\s*propertyType: "computed",\s*presence: "required",\s*primaryKey: true/,
    );
    expect(code).toMatch(/return \{\s*ProjectId: output\.projectId,/);
    // The volume exists, so the error says which one it is.
    expect(code).toContain(
      "incomplete key: ProjectId ${output?.projectId}, VolumeId ${output?.id}.",
    );

    const unreturned = withCall(source, "Mutation.volumeCreate", {
      returns: [map("id")],
    } as Partial<Call>);
    expect(() => generate(unreturned, volumeDecisions)).toThrow(
      "Ambiguous assigned key",
    );
  });

  it("shows a value that only an unused update can set as an output", () => {
    const source = withCall(volume, "Query.project", {
      returns: [
        ...volume.calls.find(({ name }) => name === "Query.project")!.returns,
        { path: "volumes.edges[].node.name", field: "name" },
      ],
    } as Partial<Call>);
    const { omitRequests: _, ...rest } = volumeDecisions as any;
    const outputs = { ...rest, outputs: ["name"] };
    const { code } = generate(source, { ...outputs, updateCalls: [] });
    expect(code).toContain("output.node?.name ?? undefined");
    expect(code).toMatch(/VolumeName: \{\s*propertyType: "computed"/);
    expect(() => generate(source, outputs)).toThrow(
      "name is not a top-level non-key output",
    );

    // The same value can also be one that the create could send.
    const region = withCall(volume, "Query.project", {
      returns: [
        ...volume.calls.find(({ name }) => name === "Query.project")!.returns,
        { path: "volumes.edges[].node.region", field: "region" },
      ],
    } as Partial<Call>);
    const shown = { ...volumeDecisions, outputs: ["region"] };
    expect(() => generate(region, shown)).toThrow("is not a top-level");
    const unsent = {
      ...shown,
      omitRequests: [...volumeDecisions.omitRequests, "input.region"],
    };
    const generated = generate(region, unsent).code;
    expect(generated).toMatch(/Region: \{\s*propertyType: "computed"/);
    expect(generated).not.toContain("region: params");
  });

  it("refuses a list that can lack the resource", () => {
    const filtered = withCall(volume, "Query.project", {
      sends: [{ path: "id", field: "projectId" }, map("region")],
    });
    expect(() => generate(filtered, volumeDecisions)).toThrow(
      "A list without it can lack the resource",
    );
    const numbered = withCall(milestone, calls.read, {
      sends: [...repo, { path: "page" }],
      returns: ["number", "title"].map((name) => ({
        path: `$[].${name}`,
        field: name,
      })),
    } as Partial<Call>);
    expect(() =>
      generate(numbered, { blueprint: numbered.id, deletes: false }),
    ).toThrow("Cannot tell how to read every page");
  });

  it.each<[string, object[], object[]]>([
    ["page[number]", [{ path: "page[number]" }], []],
    ["until", [{ path: "until" }], [{ path: "pagination.hasNext" }]],
    ["per_page", [{ path: "per_page" }], []],
    ["a token header", [], [{ path: "X-Next-Token", in: "header" }]],
    ["a total", [], [{ path: "meta.total" }]],
    ["an unfamiliar parameter", [{ path: "$top" }], []],
    ["an unfamiliar member", [], [{ path: "isLast" }]],
    ["nothing that the blueprint mentions", [], []],
    ["a cursor in each entry", [], [{ path: "items[].cursor" }]],
  ])("refuses a list whose pages it can't follow: %s", (_, sends, returns) => {
    const source = withCall(milestone, calls.read, {
      sends: [...repo, ...sends],
      returns: [
        ...["number", "title"].map((name) => ({
          path: `items[].${name}`,
          field: name,
        })),
        ...returns,
      ],
    } as Partial<Call>);
    const decisions = {
      blueprint: source.id,
      deletes: false as const,
      omitRequests: sends.map((entry) => (entry as { path: string }).path),
    };
    expect(() => generate(source, structuredClone(decisions))).toThrow(
      "Cannot tell how to read every page",
    );
    const { code } = generate(source, {
      ...decisions,
      completeList: "The docs say that the list is whole.",
    });
    expect(code).toContain("return { entries: page");
  });

  it("follows the next cursor, and not the one that the answer repeats", () => {
    const list = (...returns: object[]) =>
      withCall(milestone, calls.read, {
        pageParameter: "cursor",
        sends: [...repo, { path: "cursor" }],
        returns: [
          ...["number", "title"].map((name) => ({
            path: `items[].${name}`,
            field: name,
          })),
          { path: "cursor" },
          ...returns,
        ],
      } as Partial<Call>);
    const code = (source: Blueprint) =>
      generate(source, { blueprint: source.id, deletes: false }).code;
    expect(() => code(list())).toThrow("Cannot tell how to read every page");
    expect(code(list({ path: "next_cursor" }))).toContain(
      "next: page.next_cursor",
    );
    expect(
      code(list({ path: "next_cursor" }, { path: "X-Id", in: "header" })),
    ).toContain("next: page.body.next_cursor");
  });

  it("asks about a parameter that could hide entries of a paged list", () => {
    const source = withCall(milestone, calls.read, {
      pageParameter: "cursor",
      sends: [...repo, { path: "cursor" }, { path: "includeClosed" }],
      returns: [
        ...["number", "title"].map((name) => ({
          path: `items[].${name}`,
          field: name,
        })),
        { path: "nextCursor" },
        { path: "hasMore" },
      ],
    } as Partial<Call>);
    const decisions = {
      blueprint: source.id,
      deletes: false as const,
      omitRequests: ["includeClosed"],
    };
    expect(() => generate(source, structuredClone(decisions))).toThrow(
      "Cannot tell how to read every page",
    );
    const { code } = generate(source, {
      ...decisions,
      completeList: "The docs say that closed ones are included.",
    });
    expect(code).toContain(
      "next: page.hasMore !== false ? page.nextCursor : undefined",
    );
    expect(code).toContain("more: page.hasMore");
    expect(code).toContain("{ needsList: true }");
  });

  it("uses the page info of the resource's own connection", () => {
    const read = volume.calls.find(({ name }) => name === "Query.project")!;
    const other = { path: "services.pageInfo.hasNextPage" } as never;
    const both = withCall(volume, read.name, {
      returns: [other, ...read.returns],
    });
    expect(generate(both, volumeDecisions).code).toContain(
      "more: page.volumes?.pageInfo?.hasNextPage",
    );
    const without = withCall(volume, read.name, {
      returns: [other, ...read.returns.filter((entry) => "field" in entry)],
    });
    expect(() => generate(without, volumeDecisions)).toThrow(
      "Cannot tell how to read every page",
    );
  });

  it("ignores the deletion time of another object", () => {
    const read = volume.calls.find(({ name }) => name === "Query.project")!;
    const source = withCall(volume, read.name, {
      returns: read.returns.map((entry) =>
        entry.path.endsWith("deletedAt")
          ? {
              path: "volumes.edges[].node.backup.deletedAt",
              field: "backup.deletedAt",
            }
          : entry,
      ) as never,
    });
    source.fields = source.fields.map((item) =>
      item.name === "deletedAt"
        ? ({
            ...field("backup", "output", "object"),
            fields: [field("deletedAt", "output", "string")],
          } as never)
        : item,
    );
    expect(generate(source, volumeDecisions).code).not.toContain(
      "deletedAt !=",
    );
  });

  it("makes several update calls", () => {
    const source = withCall(milestone, calls.create, {
      sends: [...repo, map("title"), map("state")],
    });
    source.fields.push(
      field("state", "input", "string", {
        updatedBy: ["PUT /repos/{owner}/{repo}/milestones/{number}/state"],
        requiredBy: [{ call: calls.create }],
      }) as never,
    );
    source.calls
      .find(({ name }) => name === calls.read)!
      .returns.push(map("state") as never);
    source.calls.push({
      name: "PUT /repos/{owner}/{repo}/milestones/{number}/state",
      clientFunction: "setState",
      sends: [...repo, map("number"), map("state")],
      returns: [],
    } as never);
    source.operations
      .find(({ name }) => name === "update")!
      .steps.push({
        oneOfCalls: ["PUT /repos/{owner}/{repo}/milestones/{number}/state"],
      } as never);
    const { code } = generate(source, {
      blueprint: source.id,
      deletes: false,
      updateCalls: [
        calls.update,
        "PUT /repos/{owner}/{repo}/milestones/{number}/state",
      ],
    });
    // A name such as `PUT /milestones` isn't valid in code.
    expect(code).toContain("const setStateRequest = (");
    expect(code).toContain("setState(setStateRequest(key, params))");
    expect(code).toContain('if ("Title" in patch)');
    expect(code).toContain('if ("State" in patch)');
  });

  it("passes on a secret that only the create returns", () => {
    const source = withCall(milestone, calls.create, {
      returns: [map("number"), map("title"), map("token")],
    });
    source.fields.push(
      field("token", "output", "string", { sensitive: true }) as never,
    );
    const { code } = generate(source, {
      blueprint: source.id,
      deletes: false,
    });
    expect(code).toContain(
      'Token: { propertyType: "credential", value: v.string() }',
    );
    // Deploy has to record the number even if the secret is missing.
    expect(code).not.toContain("Create did not return Token");
    expect(code).toContain("Number: output.number, Token: output?.token!");
    expect(code).not.toContain("Token: string");
  });

  it("leaves out a whole field, unless an update might reset it", () => {
    const source = structuredClone(milestone);
    source.fields.push(field("policy", "input", "string") as never);
    source.calls[0]!.sends.push(map("policy") as never);
    const decisions = {
      blueprint: source.id,
      deletes: false as const,
      omitFields: ["policy"],
    };
    expect(generate(source, decisions).code).not.toMatch(/policy/i);

    const update = source.calls.find(({ name }) => name === calls.update)!;
    update.sends.push(map("policy") as never);
    update.onOmittedFields = "removed";
    expect(() => generate(source, decisions)).toThrow("might reset policy");
    const omitEvidence = { policy: "It applies to a single request." };
    expect(generate(source, { ...decisions, omitEvidence }).code).not.toMatch(
      /policy/i,
    );
  });

  it.each(["string", "json"])("hides a map of secret %s values", (value) => {
    const source = structuredClone(milestone);
    source.fields.push(
      field("env", "input", `map<string, ${value}>`, {
        sensitive: true,
      }) as never,
    );
    source.calls[0]!.sends.push(map("env") as never);
    source.calls
      .find(({ name }) => name === calls.read)!
      .returns.push(map("env") as never);
    const { code } = generate(source, { blueprint: source.id, deletes: false });
    expect(code).toMatch(/Env: \{[^}]*sensitive: true/);
    // State would otherwise hold what the provider returns as text.
    expect(code.split("readParams = ")[1]!.split("});")[0]).not.toMatch(/env/i);
  });

  it("trusts the evidence over a 404 that the blueprint can't explain", () => {
    const vague = structuredClone(milestone);
    Object.assign(vague.errors[0]!, { kind: "unknown" });
    const decisions = { blueprint: vague.id, deletes: false as const };
    const first = (code: string) =>
      code.includes("const known = errorMetadata(error)?.status === 404 ?");
    const proven = { ...decisions, notFoundEvidence: "A 404 means only that." };
    expect(first(generate(vague, proven).code)).toBe(true);
    const distrusted = { ...decisions, notFoundEvidence: false as const };
    expect(first(generate(vague, distrusted).code)).toBe(false);
  });

  it("hides the secrets inside an object that no read returns", () => {
    const source = structuredClone(milestone);
    const inside = [
      field("image", "input", "string"),
      field("env", "input", "map<string, string>", { sensitive: true }),
      field("files", "input", "list<object>", {
        fields: [
          field("path", "input", "string"),
          field("content", "input", "string", { sensitive: true }),
        ],
      } as never),
    ];
    source.fields.push(
      field("config", "input", "object", {
        updatedBy: [calls.update],
        fields: inside,
      } as never) as never,
    );
    for (const at of [0, 2])
      source.calls[at]!.sends.push(map("config") as never);
    source.calls[1]!.returns.push(map("config") as never);
    const choice = { required: true, membersEvidence: "A PUT replaces it." };
    const decisions = { blueprint: source.id, deletes: false as const };
    expect(() =>
      generate(source, {
        ...decisions,
        fields: { config: { required: true } },
      }),
    ).toThrow("Set writeOnly to true in fields.config");
    const { code } = generate(source, {
      ...decisions,
      fields: { config: { ...choice, writeOnly: true } },
    });
    const plain = code.replace(/[\s"]/g, "");
    expect(plain).toContain("path:[env,*]");
    expect(plain).toContain("path:[files,*,content]");
    expect(code).not.toContain("Config: output");
  });

  it("accepts an update with POST for a single value, but not for a list", () => {
    const post = JSON.parse(
      JSON.stringify(milestone).replaceAll(
        calls.update,
        `POST ${base}/{number}`,
      ),
    ) as Blueprint;
    const decisions = { blueprint: post.id, deletes: false as const };
    expect(generate(post, decisions).code).toContain("update: async");

    post.fields.find(({ name }) => name === "title")!.type = "list<string>";
    expect(() => generate(post, decisions)).toThrow("might add to title");
    const fields = { title: { membersEvidence: "It overwrites the list." } };
    expect(generate(post, { ...decisions, fields }).code).toContain(
      "update: async",
    );

    Object.assign(
      post.fields.find(({ name }) => name === "title")!,
      {
        onOmittedEntries: { entries: "removed" },
      },
    );
    expect(generate(post, decisions).code).toContain("update: async");
  });

  it("asks whether an update with POST might add to a list in an object", () => {
    const post = JSON.parse(
      JSON.stringify(milestone).replaceAll(
        calls.update,
        `POST ${base}/{number}`,
      ),
    ) as Blueprint;
    const title = post.fields.find(({ name }) => name === "title")!;
    const decisions = { blueprint: post.id, deletes: false as const };
    const inside = { role: "input", notes: [] };
    Object.assign(title, {
      type: "object",
      fields: [{ ...inside, name: "tags", type: "list<string>" }],
    });
    expect(() => generate(post, decisions)).toThrow("might add to title.tags");
    const fields = { title: { membersEvidence: "It replaces the title." } };
    expect(generate(post, { ...decisions, fields }).code).toContain(
      "update: async",
    );

    Object.assign(title, { type: "json", fields: undefined });
    expect(() => generate(post, decisions)).toThrow("might add to title");
  });

  const member = (name: string, type: string, rest = {}) => ({
    role: "input",
    notes: [],
    name,
    type,
    ...rest,
  });
  it.each([
    ["a map", member("tags", "map<string, string>"), "title.tags"],
    [
      "a list in a nested object",
      member("meta", "object", { fields: [member("tags", "list<string>")] }),
      "title.meta.tags",
    ],
    [
      "a list in the entries of a list",
      member("rows", "list<object>", {
        onOmittedEntries: { entries: "removed" },
        fields: [member("tags", "list<string>")],
      }),
      "title.rows[].tags",
    ],
    [
      "nothing for a list that loses omitted entries",
      member("tags", "list<string>", {
        onOmittedEntries: { entries: "removed" },
      }),
      undefined,
    ],
  ])("asks about an update with POST: %s", (_, inside, path) => {
    const post = JSON.parse(
      JSON.stringify(milestone).replaceAll(
        calls.update,
        `POST ${base}/{number}`,
      ),
    ) as Blueprint;
    Object.assign(
      post.fields.find(({ name }) => name === "title")!,
      {
        type: "object",
        fields: [inside],
      },
    );
    const run = () =>
      generate(post, { blueprint: post.id, deletes: false as const });
    if (path) expect(run).toThrow(`might add to ${path} and keep`);
    else expect(run().code).toContain("update: async");
  });

  it("refuses an update with DELETE", () => {
    const unset = JSON.parse(
      JSON.stringify(milestone).replaceAll(
        calls.update,
        `DELETE ${base}/{number}/title`,
      ),
    ) as Blueprint;
    const decisions = { blueprint: unset.id, deletes: false as const };
    expect(() => generate(unset, decisions)).toThrow("might add to title");
  });

  it("takes every shared helper from the resource package", () => {
    const source = structuredClone(milestone);
    source.fields.push(
      field("note", "input", "string", {
        updatedBy: [calls.update],
        clearedBy: [calls.update],
        clearRequest: { value: "null" },
        returnedBy: [calls.read],
      }) as never,
    );
    for (const call of source.calls) {
      if (call.name === calls.create || call.name === calls.update)
        call.sends.push(map("note") as never);
      if (call.name === calls.read) call.returns.push(map("note") as never);
      if (call.name === calls.update) delete call.onOmittedFields;
    }
    const { code } = generate(source, { blueprint: source.id, deletes: false });
    expect(code).toContain("unsetSettings(");
    expect(code).not.toContain("src/resources/utils");
  });

  it("still refuses an existing resource if the create returns only a secret", () => {
    const named = withCall(milestone, calls.create, {
      returns: [map("token")],
    });
    named.identity.fields = ["owner", "repo", "title"];
    named.fields = [
      ...named.fields.filter(({ name }) => name !== "number"),
      field("token", "output", "string", { sensitive: true }) as never,
    ].map((entry) => ({ ...entry, updatedBy: undefined })) as never;
    for (const call of named.calls.slice(1)) {
      call.sends = [...repo, map("title")] as never;
      call.returns = [map("title")] as never;
    }
    named.operations = named.operations.filter(({ name }) => name !== "update");
    const { code } = generate(named, {
      blueprint: named.id,
      deletes: false,
      acceptCreateRace: { createEvidence: "a", readEvidence: "b" },
    });
    expect(code).toContain("Refusing to take over an existing");
    expect(code).toContain("Token: output?.token!");
  });

  it("passes on a secret inside an object that the create returns", () => {
    const source = withCall(milestone, calls.create, {
      returns: [
        map("number"),
        map("title"),
        { path: "access.connection", field: "connection" },
      ],
    } as Partial<Call>);
    source.fields.push(
      field("connection", "output", "object", {
        fields: [
          field("host", "output", "string"),
          field("password", "output", "string", { sensitive: true }),
        ],
      }) as never,
    );
    const decisions = { blueprint: source.id, deletes: false as const };
    const { code } = generate(source, decisions);
    expect(code).toMatch(/ConnectionPassword: \{\s*propertyType: "credential"/);
    expect(code).toContain(
      "ConnectionPassword: output?.access?.connection?.password!",
    );
    const without = generate(source, {
      ...decisions,
      omitFields: ["connection"],
    });
    expect(without.code).not.toContain("Password");
  });

  it("refuses a secret that deploy can't pass on", () => {
    const secret = (name: string, more = {}) => {
      const source = withCall(milestone, calls.create, {
        returns: [map("number"), map("title"), map(name)],
      });
      source.fields.push(
        field(name, "output", "string", { sensitive: true, ...more }) as never,
      );
      if (name.includes(".")) {
        source.fields.push(
          field(name.split(/[.[]/)[0]!, "output", "list<object>", {
            fields: [field("secret", "output", "string", { sensitive: true })],
          }) as never,
        );
        source.fields = source.fields.filter((entry) => entry.name !== name);
      }
      return () => generate(source, { blueprint: source.id, deletes: false });
    };
    expect(secret("signing[].secret")).toThrow("in a list");
    expect(
      secret("token", { omittedFromResponseWhen: "There is no URL." }),
    ).toThrow("doesn't always return");
  });

  it("asks about a returned value that looks like a secret", () => {
    const source = withCall(milestone, calls.create, {
      returns: [
        map("number"),
        map("title"),
        map("token"),
        { path: "root_password" },
        { path: "url", text: "The password is part of it." },
      ],
    } as Partial<Call>);
    source.fields.push(field("token", "output", "string") as never);
    const decisions = { blueprint: source.id, deletes: false as const };
    expect(() => generate(source, decisions)).toThrow(
      "The create returns root_password, url,",
    );
    expect(() =>
      generate(source, {
        ...decisions,
        secrets: { root_password: false, url: false },
      }),
    ).toThrow("token might be a secret");
    const { code } = generate(source, {
      ...decisions,
      secrets: { root_password: false, url: false, token: true },
    });
    expect(code).toContain('Token: { propertyType: "credential"');
  });

  it.each([
    ["secrets", "key", ""],
    ["connection", "uri", "The password is part of it."],
  ])("asks about %s.%s that the create returns", (top, name, description) => {
    const source = withCall(milestone, calls.create, {
      returns: [map("number"), map("title"), map(top)],
    });
    source.fields.push(
      field(top, "output", "object", {
        fields: [{ ...field(name, "output", "string"), description }],
      }) as never,
    );
    const decisions = { blueprint: source.id, deletes: false as const };
    expect(() => generate(source, decisions)).toThrow(
      `${top}.${name} might be a secret`,
    );
    const secrets = { [`${top}.${name}`]: false };
    expect(() => generate(source, { ...decisions, secrets })).not.toThrow();
  });

  it("refuses a secret that the create might not return", () => {
    const source = withCall(milestone, calls.create, {
      returns: [
        map("number"),
        map("title"),
        { ...map("token"), nullWhen: "the model allows it" },
      ],
    } as Partial<Call>);
    source.fields.push(
      field("token", "output", "string", { sensitive: true }) as never,
    );
    const decisions = { blueprint: source.id, deletes: false as const };
    expect(() => generate(source, decisions)).toThrow(
      "doesn't always return this secret",
    );
    const { code } = generate(source, { ...decisions, omitFields: ["token"] });
    expect(code).not.toContain("Token");
  });

  it("can refuse a change that the blueprint allows", () => {
    const source = structuredClone(milestone);
    source.fields.push(
      field("color", "input", "string", {
        updatedBy: [calls.update],
      }) as never,
    );
    for (const at of [0, 2])
      source.calls[at]!.sends.push(map("color") as never);
    source.calls[1]!.returns.push(map("color") as never);
    const decisions = {
      blueprint: source.id,
      deletes: false as const,
      fields: { color: { required: true } },
    };
    const message = "Put Title back.";
    const fixed = generate(source, {
      ...decisions,
      fields: { ...decisions.fields, title: { rejectReplace: message } },
    }).code;
    const title = /Title: \{[^}]*immutable: true[^}]*rejectReplace/;
    expect(fixed).toMatch(title);
    expect(fixed).toContain(message);
    // The update can need the value, so it repeats it.
    expect(fixed).toMatch(/updateRequest[\s\S]*title: params\.Title/);
    expect(generate(source, decisions).code).not.toMatch(title);
  });

  it("can replace a resource whose field only an unused call changes", () => {
    const moved = structuredClone(milestone);
    moved.fields.push(
      field("color", "input", "string", {
        updatedBy: ["POST /move"],
      }) as never,
    );
    moved.calls[0]!.sends.push(map("color") as never);
    moved.calls[1]!.returns.push(map("color") as never);
    moved.calls.push({
      name: "POST /move",
      sends: [...repo, map("number"), map("color")],
      returns: [],
    } as never);
    moved.operations
      .find(({ name }) => name === "update")!
      .steps.push({ oneOfCalls: ["POST /move"] } as never);
    const decisions = {
      blueprint: moved.id,
      deletes: false as const,
      updateCalls: [calls.update],
    };
    expect(() => generate(moved, decisions)).toThrow(
      "Only POST /move can change color",
    );
    const { code } = generate(moved, {
      ...decisions,
      fields: { color: { replace: true } },
    });
    expect(code).toMatch(/Color: \{[^}]*immutable: true/);
  });

  describe("when a call returns before the service has finished", () => {
    const states = ["provisioning", "ready", "error", "deleting"];
    const poll = {
      call: calls.read,
      field: "state",
      succeedsWhen: ["ready"],
      failsWhen: ["error"],
    };
    const withState = (polled: string[], values = states) => {
      const source = withCall(milestone, calls.read, {
        returns: [map("number"), map("title"), map("state")],
      });
      source.fields.push(field("state", "output", "enum", { values }) as never);
      for (const { name, steps } of source.operations) {
        if (polled.includes(name)) Object.assign(steps[0]!, { poll });
      }
      return source;
    };
    const decisions = { blueprint: milestone.id, deletes: false };

    it("waits for the create, the update and the delete", () => {
      const { code } = generate(withState(["create", "update"]), {
        ...decisions,
        waitForDelete: true,
      });
      expect(code).toMatch(
        /import \{[^}]*\bcheckState,[^}]*\bkeepContext,[^}]*\bwaiting\b[^}]*\} from "@notation\/resource"/,
      );
      expect(code).not.toContain("utils/wait");
      expect(code).toContain("read: async (key, context) =>");
      expect(code).toContain(
        '{"changing":["provisioning","deleting"],"failed":["error"]}',
      );
      expect(code).toContain("{ updated: true }");
      expect(code).toContain("{ deleting: true }");
    });

    it("asks which states to wait for if the blueprint doesn't say", () => {
      const source = withState([]);
      expect(() =>
        generate(source, { ...decisions, waitForDelete: false }),
      ).toThrow(
        /state \(provisioning, ready, error, deleting\)\. Set waitStates/,
      );
      const { code } = generate(source, {
        ...decisions,
        waitStates: {},
        waitForDelete: false,
      });
      expect(code).not.toContain("checkState");
    });

    it("asks about a state that the blueprint doesn't explain", () => {
      const source = withState(["create"], [...states, "provisioned"]);
      expect(() =>
        generate(source, { ...decisions, waitForDelete: true }),
      ).toThrow("whether provisioned of state means");
      const { code } = generate(source, {
        ...decisions,
        waitForDelete: true,
        waitStates: { state: ["provisioning", "provisioned"] },
        failedStates: {},
      });
      expect(code).toContain('"changing":["provisioning","provisioned"]');

      const unlisted = withState([]);
      const state = unlisted.fields.find(({ name }) => name === "state")!;
      Object.assign(state, { type: "string", values: undefined });
      expect(() => generate(unlisted, decisions)).toThrow(
        "state (values unknown)",
      );
    });

    it("takes a resource in a deleted state for missing", () => {
      const source = withState([], ["STATE_ACTIVE", "STATE_REVOKED"]);
      expect(() => generate(source, decisions)).toThrow("Set deletedStates");
      const { code } = generate(source, {
        ...decisions,
        deletedStates: { state: ["STATE_REVOKED"] },
        waitStates: {},
      });
      expect(code).toContain("STATE_REVOKED");
      expect(code).toContain("ResourceNotFoundError");
      expect(() =>
        generate(source, { ...decisions, deletedStates: { other: ["x"] } }),
      ).toThrow("deletedStates needs one field");
    });

    it("asks whether a delete finishes later", () => {
      expect(() => generate(withState(["create"]), decisions)).toThrow(
        /state can be deleting\. Set waitForDelete/,
      );
    });

    it("asks which states mean a failure", () => {
      const source = withState([], ["CERT_PENDING", "CERT_OK", "CERT_ERROR"]);
      const waitStates = { state: ["CERT_PENDING"] };
      expect(() => generate(source, { ...decisions, waitStates })).toThrow(
        "CERT_OK, CERT_ERROR of state would mean",
      );
      const { code } = generate(source, {
        ...decisions,
        waitStates,
        failedStates: { state: ["CERT_ERROR"] },
      });
      expect(code).toContain(
        '{"changing":["CERT_PENDING"],"failed":["CERT_ERROR"]}',
      );
      expect(() =>
        generate(source, {
          ...decisions,
          waitStates,
          failedStates: { state: ["ERROR"] },
        }),
      ).toThrow("state has no value ERROR, which failedStates names");
      expect(() =>
        generate(source, {
          ...decisions,
          waitStates: {},
          failedStates: { state: ["CERT_ERROR"] },
        }),
      ).toThrow("failedStates needs the field of waitStates");
    });
  });

  it("reads the body of an answer that has a mapped header", () => {
    const returns = [
      map("number"),
      map("title"),
      { path: "etag", type: "string", in: "header" },
    ] as unknown as Call["returns"];
    const source = withCall(milestone, calls.read, { returns });
    const { code } = generate(source, {
      blueprint: source.id,
      deletes: false,
    });
    expect(code).toContain("Title: output.body?.title");
    expect(code).toContain("Number: output.number");
  });

  it("treats a list answer without the key as an unknown outcome", () => {
    const entry = (name: string) => ({ path: `$[].${name}`, field: name });
    const source = withCall(milestone, calls.create, {
      sends: [...repo, entry("title")],
      returns: [entry("number"), entry("title")],
    });
    const { code } = generate(source, {
      blueprint: source.id,
      deletes: false,
    });
    expect(code).toContain("if (output?.length !== 1)");
    expect(code.match(/throw mapToCreatedError\(\s*new Error/g)).toHaveLength(
      2,
    );
    expect(code).not.toMatch(/throw new Error\(\s*["`](Create did|createM)/);
  });

  it("calls GraphQL fields by name or client function", () => {
    const source = withCall(team, "Query.team", { clientFunction: "getTeam" });
    const { code } = generate(source, {
      blueprint: source.id,
      deletes: "issues",
    });
    expect(code).toContain("teams.teamCreate(createRequest(params))");
    expect(code).toContain("teams.getTeam(keyRequest(key))");
    expect(code).toContain("GetTeamOutput");
    expect(code).toContain("TeamId: output.team.id");
    expect(code).toContain("if (output?.team?.id == null ||");
    expect(code).toContain("throw mapToCreatedError(");
    expect(code).toMatch(/input: \{\s*name: params\.TeamName/);
  });

  it.each(["teamUpsert", "teamCreateOrUpdate", "createOrUpdateTeam"])(
    "refuses %s, which can update a resource",
    (name) => {
      const text = JSON.stringify(team).replaceAll("teamCreate", name);
      const source = JSON.parse(text) as Blueprint;
      expect(() =>
        generate(source, { blueprint: source.id, deletes: "issues" }),
      ).toThrow("might return or change an existing resource");
    },
  );

  it.each(["createTeam", "createOrganization"])("accepts %s", (name) => {
    const text = JSON.stringify(team).replaceAll("teamCreate", name);
    const source = JSON.parse(text) as Blueprint;
    const { code } = generate(source, {
      blueprint: source.id,
      deletes: "issues",
    });
    expect(code).toContain(`teams.${name}(`);
  });

  it("refuses a GraphQL read that can't tell a missing resource", () => {
    const source = { ...team, errors: [] };
    expect(() =>
      generate(source, { blueprint: source.id, deletes: "issues" }),
    ).toThrow('no "not found" error for Query.team');
  });

  it("takes a key that is the whole answer", () => {
    const source = withCall(team, "Mutation.teamCreate", {
      returns: [{ path: "$", field: "id" }],
    });
    const { code } = generate(source, {
      blueprint: source.id,
      deletes: "issues",
    });
    expect(code).toContain("return { TeamId: output }");
  });
});
