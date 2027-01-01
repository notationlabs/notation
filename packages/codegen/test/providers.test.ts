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
    expect(code).toContain("status === 404");
  });

  it("expects null for an unset input that the read can return as null", () => {
    const source = structuredClone(milestone);
    delete source.fields.find(({ name }) => name === "title")!.requiredBy;
    const read = source.calls.find(({ name }) => name === calls.read)!;
    Object.assign(read.returns[1]!, { nullWhen: "the title isn't set" });
    const { code } = generate(source, {
      blueprint: source.id,
      deletes: false,
      fields: { title: { clear: "" } },
    });
    expect(code).toContain("default: null");
    expect(code).toContain("title: params.Title ?? undefined");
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
      ).toThrow("upsert");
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
