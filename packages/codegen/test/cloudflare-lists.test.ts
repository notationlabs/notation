import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { bloodCode } from "../src/generate.ts";
import { loadBlueprint, type Blueprint } from "../src/blueprint.ts";
import { generate } from "../src/draft.ts";

const installed = join(
  import.meta.dirname,
  "../../cloudflare/node_modules/@notation/blueprints-cloudflare",
);
const load = (path: string) => loadBlueprint(join(installed, `${path}.json`));
const make = (b: Blueprint, decisions: object) =>
  generate(b, { blueprint: b.id, deletes: "test data", ...decisions });

describe("a Cloudflare resource that a read finds in a list", () => {
  const rules = "GET /zones/{zone_id}/firewall/access_rules/rules";
  const accessRule = load("firewall/zone-access-rule");
  const choices = {
    omitRequests: [
      "mode",
      "configuration",
      "configuration.target",
      "configuration.value",
      "notes",
      "match",
      "cascade",
    ],
    fields: {
      zone_id: { external: true },
      mode: { required: true },
      notes: { required: true },
    },
  };

  it("is looked for on every numbered page", () => {
    expect(make(accessRule, choices).code).toMatch(
      /findInPages\(async \(number\) => \{[^]+page: number \}[^]+info: page\.result_info[^]+\(entry\) => \[entry\.id\], \[key\.ZoneAccessRuleId\]/,
    );
  });

  it("is refused if a page could be missed", () => {
    const b = structuredClone(accessRule);
    const list = b.calls.find((call) => call.name === rules)!;
    list.returns = list.returns.filter(
      ({ path }) => !path.startsWith("result_info.total"),
    );
    expect(() => make(b, choices)).toThrow("how to read every page");

    const limited = structuredClone(accessRule);
    const call = limited.calls.find((call) => call.name === rules)!;
    call.sends = call.sends.filter(({ path }) => path !== "page");
    delete call.pageParameter;
    expect(() => make(limited, choices)).toThrow("how to read every page");
  });

  it("is refused if the list belongs to a resource that isn't in the key", () => {
    expect(() => make(load("workers-builds/trigger"), {})).toThrow(
      "needs external_script_id, which isn't in the key",
    );
  });

  it("can be in a list without pages", () => {
    const { code, plan } = make(load("stream/signing-key"), {});
    expect(code).toContain("findEntry(async () =>");
    expect(() =>
      bloodCode([{ source: "key", plan }], [load("stream/signing-key")]),
    ).toThrow("finds the resource in a list");
  });
});
