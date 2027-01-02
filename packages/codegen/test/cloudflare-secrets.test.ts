import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { loadBlueprint, type Blueprint } from "../src/blueprint.ts";
import { generate } from "../src/draft.ts";
import { bloodCode } from "../src/generate.ts";

const installed = join(
  import.meta.dirname,
  "../../cloudflare/node_modules/@notation/blueprints-cloudflare",
);
const load = (path: string) => loadBlueprint(join(installed, `${path}.json`));
const make = (b: Blueprint, decisions: object) =>
  generate(b, { blueprint: b.id, deletes: "test data", ...decisions });

describe("a secret inside an object of a Cloudflare resource", () => {
  const integration = load("devices/posture-integration");
  const fields = Object.fromEntries(
    ["config", "interval", "name"].map((name) => [name, { required: true }]),
  );

  it("is taken from the config, and never left out of an update", () => {
    const { code } = make(integration, { fields });
    expect(code).toMatch(
      /Config: withSecrets\([^\n]*output\.config[^\n]*, config\?\.Config, \["client_secret"/,
    );
    expect(code).toMatch(/config: checkedSecrets\(params\.Config, \[/);
    expect(code).toContain("read: async (key, _context, params) =>");
    expect(code).toMatch(/Config: \{[^]+?sensitive: /);
  });

  it("is refused in Blood", () => {
    const { plan } = make(integration, { fields });
    expect(() =>
      bloodCode([{ source: "integration", plan }], [integration]),
    ).toThrow("a secret inside another value");
  });

  it("is refused in an entry of a list", () => {
    const b = structuredClone(integration);
    const config = b.fields.find((field) => field.name === "config")!;
    const secret = config.fields!.find((field) => field.sensitive)!;
    config.fields!.push({
      ...secret,
      name: "keys",
      type: "list<object>",
      sensitive: undefined,
      neverReturned: undefined,
      fields: [{ ...secret, name: "key", neverReturned: undefined }],
    } as never);
    expect(() => make(b, { fields })).toThrow(
      "config.keys[].key needs custom handling",
    );
  });
});
