import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { loadBlueprint } from "../src/blueprint.ts";
import type { Decisions } from "../src/decisions.ts";
import { generate } from "../src/draft.ts";
import { bloodCode } from "../src/generate.ts";

const cloudflare = join(import.meta.dirname, "../../cloudflare");
const installed = "node_modules/@notation/blueprints-cloudflare";

/** Generates the resource with other decisions for its fields. */
function generated(
  path: string,
  fields: (fields: Decisions["fields"]) => Decisions["fields"] = (own) => own,
) {
  const file = join(cloudflare, `src/resources/${path}.resource.json`);
  const spec = JSON.parse(readFileSync(file, "utf8")) as Decisions;
  const blueprint = loadBlueprint(
    join(
      cloudflare,
      installed,
      `${spec.blueprint.replace("cloudflare/", "")}.json`,
    ),
  );
  const result = generate(blueprint, { ...spec, fields: fields(spec.fields) });
  const blood = () =>
    [
      ...bloodCode(
        [{ source: "test.resource.json", plan: result.plan }],
        [blueprint],
      ),
    ]
      .filter(([file]) => file.includes("notation/cloudflare/resources"))
      .map(([, code]) => code)
      .join("\n");
  return { code: result.code, blood };
}

const userAgent = "firewall/firewall-user-agent-rule";
const lockdown = "firewall/firewall-zone-lockdown";

it("compares a text in the form that Cloudflare stores", () => {
  const { code, blood } = generated(userAgent);
  expect(code).toMatch(
    /withOwnForm\(\{ \.\.\.key[^;]+ params, \{"Description":"html"\}\)/,
  );
  expect(blood()).toContain(
    'own_form(found.description, notation.cloudflare.param(i, "Description").as_str())',
  );
});

it("accepts storedAs only for a value that deploy compares", () => {
  const storedAs = { form: "html" as const, evidence: "A test shows it." };
  for (const [path, field] of [
    [lockdown, "description"],
    [userAgent, "zone_id"],
  ] as const) {
    expect(() =>
      generated(path, (own) => ({
        ...own,
        [field]: { ...own[field], storedAs },
      })),
    ).toThrow(`Leave out storedAs for ${field}`);
  }
  const lowercase = generated(userAgent, (own) => ({
    ...own,
    description: {
      ...own.description,
      storedAs: { ...storedAs, form: "lowercase" },
    },
  }));
  expect(lowercase.blood).toThrow("storedAs for description");
});

it("refuses an update that would reset a setting it can't send", () => {
  const { code, blood } = generated(lockdown);
  expect(code).toContain(
    'refuseResets("FirewallZoneLockdown", { Paused: [params.Paused, current.paused], Priority: [params.Priority] })',
  );
  const update = blood().split("pub fn update(")[1]!;
  const check = update.indexOf("found.paused == .Some(true)");
  expect(check).toBeGreaterThan(0);
  expect(update.indexOf("update_zone_lockdown(")).toBeGreaterThan(check);
  expect(() =>
    generated(userAgent, (own) => ({
      ...own,
      mode: { resetByUpdate: "It doesn't." },
    })),
  ).toThrow("Leave out resetByUpdate for mode");
});

it("leaves out a member that Cloudflare adds to an input", () => {
  const policy = "notifications/notification-policy";
  expect(generated(policy).code).toContain(
    'withoutOutputs(output.mechanisms, ["webhooks[].name"])',
  );
  expect(() =>
    generated(policy, (own) => ({
      ...own,
      mechanisms: {
        external: true,
        addedMembers: { "webhooks[].id": "It doesn't." },
      },
    })),
  ).toThrow("Leave out webhooks[].id of addedMembers");
});
