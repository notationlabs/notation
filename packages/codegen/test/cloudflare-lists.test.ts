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

const whole = { completeList: "One answer has every key." };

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

  it("needs evidence if the list has no pages", () => {
    const key = load("stream/signing-key");
    expect(() => make(key, {})).toThrow("set completeList to that evidence");
    const { code, plan } = make(key, whole);
    expect(code).toContain("findEntry(async () =>");
    expect(code).toContain("needsList: true");
    expect(() =>
      bloodCode([{ source: "key", plan }], [load("stream/signing-key")]),
    ).toThrow("finds the resource in a list");
  });

  it("can't lose a parameter of the call's path", () => {
    const at = "external_script_id";
    const b = load("workers-builds/trigger");
    expect(() => make(b, { omitRequests: [at] })).toThrow(`needs ${at}`);
    const removed = structuredClone(load("stream/signing-key"));
    const call = removed.calls.find(({ name }) => name.startsWith("DELETE "))!;
    const name = `${call.name}/{${at}}`;
    call.sends.push({ path: at, in: "path", type: "string" } as never);
    const text = JSON.stringify(removed).replaceAll(
      JSON.stringify(call.name),
      JSON.stringify(name),
    );
    expect(() =>
      make(JSON.parse(text), { ...whole, omitRequests: [at] }),
    ).toThrow(`Unmapped request field ${at}. The call's path needs it`);
  });

  it("is missing if the entry says that it is deleted", () => {
    const b = load("stream/signing-key");
    const { code } = make(b, { ...whole, deletedWhenSet: "created" });
    expect(code).toMatch(/if \(!output \|\| output\.created != null\)/);
  });
});

describe("a deleted Cloudflare resource that the read still returns", () => {
  it("is missing if the read says when it was deleted", () => {
    const fields = {
      tunnel_id: { external: true },
      virtual_network_id: { external: true, required: true },
      comment: { required: true },
    };
    const newKeyEvidence = "Cloudflare refuses a route that exists.";
    const { code } = make(load("tunnels/route"), { fields, newKeyEvidence });
    expect(code).toContain("output.deleted_at != null");
  });

  it("needs the states that mean that it is gone", () => {
    const certificate = load("ssl/origin-pull-certificate");
    const choose = (decisions: object) =>
      make(certificate, {
        newKeyEvidence: "Each upload makes a certificate.",
        fields: { zone_id: { external: true } },
        ...decisions,
      }).code;
    expect(() => choose({})).toThrow("Set deletedStates");
    expect(choose({ deletedStates: { status: ["deleted"] } })).toContain(
      '["deleted"].includes(String(output.status))',
    );
  });
});

describe("a Cloudflare create that answers with a list", () => {
  const ramp = load("magic-transit/cf1-site-ramp");
  const fields = {
    cf1_site_id: { external: true },
    source_ramp_id: { external: true },
    type: { name: "RampType" },
  };

  it("needs evidence that the list has only the new resource", () => {
    expect(() => make(ramp, { fields })).toThrow(
      "each request makes exactly one new resource, and that the answer lists only that resource",
    );
  });

  it("gives the keys in its error if the list has others", async () => {
    const { code } = make(ramp, { fields, newKeyEvidence: "test evidence" });
    const check = /const created = [^]+?\n\s+return \{[^}]+\};/.exec(code)![0];
    const created = new Function("output", check) as (o: unknown) => object;
    expect(created([{ id: "a" }])).toEqual({ Cf1SiteRampId: "a" });
    expect(() => created([{ id: "a" }, { id: "b" }])).toThrow("[a, b]");
    expect(() => created([])).toThrow("instead of one");
    expect(() => created(null)).toThrow("instead of one");
  });
});

describe("a Cloudflare call that reports a failure in its result", () => {
  const b = structuredClone(load("stream/signing-key"));
  const reports = (method: string) => {
    const copy = structuredClone(b);
    copy.calls
      .find(({ name }) => name.startsWith(method))!
      .returns.push({ path: "result.success", type: "boolean" } as never);
    return copy;
  };

  it("fails the delete", () => {
    expect(make(reports("DELETE "), whole).code).toMatch(
      /checkFailures\([^;]+output\?\.success,?\s*\)/,
    );
  });

  it("is refused if a create could lose the resource", () => {
    expect(() => make(reports("POST "), whole)).toThrow(
      "can make the resource and list what it failed for in success",
    );
  });
});
