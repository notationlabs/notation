import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadBlueprint, type Blueprint } from "../src/blueprint.ts";
import { generate } from "../src/draft.ts";

const installed = join(
  import.meta.dirname,
  "../../cloudflare/node_modules/@notation/blueprints-cloudflare",
);
const load = (path: string) => loadBlueprint(join(installed, `${path}.json`));
const code = (b: Blueprint, decisions: object) =>
  generate(b, { blueprint: b.id, deletes: "test data", ...decisions }).code;

describe("an object of a Cloudflare resource", () => {
  const pools = "/accounts/{account_id}/load_balancers/pools";
  const pool = load("load-balancers/pool");
  const decisions = {
    newKeyEvidence: "Two pools can have the same name.",
    updateCall: `PUT ${pools}/{pool_id}`,
    fields: {
      monitor: { external: true },
      monitor_group: { external: true },
      origins: { external: true },
    },
  };

  it("leaves the members that only Cloudflare sets out of the read", () => {
    const pattern = /Origins: withoutOutputs\(output\.origins, \[([^\]]+\])+\)/;
    expect(code(pool, decisions)).toMatch(pattern);
  });

  it("is refused if it would lose a secret that Cloudflare shows once", () => {
    const b = structuredClone(pool);
    const origins = b.fields.find((field) => field.name === "origins")!;
    const added = { ...origins.fields![0]!, name: "token", role: "output" };
    origins.fields!.push({ ...added, sensitive: true } as never);
    expect(() => code(b, decisions)).toThrow(
      /returns the secret origins\S*token, which the resource would lose/,
    );
    const omitFields = ["origins[].token"];
    // The read strips it, so that the state never has it.
    expect(code(b, { ...decisions, omitFields })).toContain('"[].token"])');
  });

  it("is refused if the update can't change a member", () => {
    const b = structuredClone(pool);
    const origins = b.fields.find((field) => field.name === "origins")!;
    const weight = origins.fields!.find((field) => field.name === "weight")!;
    weight.updatedBy = [`PATCH ${pools}/{pool_id}`];
    expect(() => code(b, decisions)).toThrow(/does not change origins.*weight/);
  });

  it("is refused if an update might give the entries of a list new IDs", () => {
    expect(() =>
      code(load("dlp/custom-profile"), {
        newKeyEvidence: "Each profile has its own ID.",
        omitFields: ["entries[].words", "entries[].entry_id"],
      }),
    ).toThrow("can't give the ID of an entry of entries");
  });

  it("can be sent member by member", () => {
    const zone = load("zones/zone");
    const choices = {
      newKeyEvidence: "Cloudflare refuses a zone that exists.",
      fields: { type: { required: true } },
    };
    expect(code(zone, choices)).toMatch(/id: params\.Account\.id/);

    // A request that can't take a member would lose it.
    const b = structuredClone(zone);
    const account = b.fields.find((field) => field.name === "account")!;
    account.fields!.push({ ...account.fields![0]!, name: "unit" });
    expect(() => code(b, choices)).toThrow(/does not send account\.unit/);

    // A change that removes a member from the config might do nothing.
    const update = b.calls.find(
      (call) => call.name === "PATCH /zones/{zone_id}",
    )!;
    for (const name of ["POST /zones", update.name]) {
      const { sends } = b.calls.find((call) => call.name === name)!;
      if (name === update.name)
        sends.push({ path: "account.id", field: "account.id" });
      sends.push({ path: "account.unit", field: "account.unit" });
    }
    b.calls
      .find((call) => call.name === "GET /zones/{zone_id}")!
      .returns.push({ path: "result.account.unit", field: "account.unit" });
    for (const field of [account, ...account.fields!]) {
      if (field.role === "output") continue;
      Object.assign(field, { createOnly: undefined, updatedBy: [update.name] });
    }
    const proven = {
      ...choices.fields,
      account: { required: true, membersEvidence: "It clears the unit." },
    };
    const required = {
      ...choices,
      fields: { ...choices.fields, account: { required: true } },
    };
    expect(() => code(b, required)).toThrow(/might keep .*account\.unit/);
    expect(code(b, { ...choices, fields: proven })).toContain(
      "unit: params.Account.unit",
    );
    update.onOmittedFields = "removed";
    expect(() => code(b, required)).not.toThrow("might keep");
  });

  it("is refused if the update sends other fields inside it", () => {
    expect(() =>
      code(load("cloudforce-one/collection"), {
        fields: {
          name: { required: true },
          columns: { replace: true },
          description: { required: true, writeOnly: true },
          project_id: { required: true, writeOnly: true, external: true },
          tags: { required: true, writeOnly: true },
        },
      }),
    ).toThrow("sends other fields inside metadata");
  });

  it("is read from the members that the blueprint returns one by one", () => {
    const choose = (names: string[], choice: object) =>
      Object.fromEntries(
        names.map((name) => [name, { required: true, ...choice }]),
      );
    const lists = ["include", "exclude", "require", "approval_groups"];
    const unread = [
      "isolation_required",
      "mfa_config",
      "policy_resolution_account_id",
    ];
    const make = (config: object) =>
      code(load("access/policy"), {
        newKeyEvidence: "Two policies can have the same name.",
        fields: {
          ...choose(lists, {}),
          ...choose(unread, { writeOnly: true }),
          mfa_config: config,
        },
      });
    const config = { required: true, writeOnly: true };
    expect(() => make(config)).toThrow(
      "might keep mfa_config.allowed_authenticators",
    );
    const result = make({ ...config, membersEvidence: "The PUT resets it." });
    expect(result).toContain("ConnectionRules: output.connection_rules");
    expect(result).toContain("Include: output.include");
  });
});
