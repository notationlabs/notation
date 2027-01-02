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
  ) as Record<string, object>;
  const proven = {
    ...fields,
    config: { required: true, membersEvidence: "The PATCH replaces config." },
  };
  const secrets = ["client_secret", "client_key", "access_client_secret"];

  it("needs evidence that an update removes it, or is left out", () => {
    expect(() => make(integration, { fields })).toThrow(
      /might keep config\.client_secret, .*Set membersEvidence in fields\.config/,
    );
    const omitFields = secrets.map((name) => `config.${name}`);
    const { code } = make(integration, { fields, omitFields });
    expect(code).not.toContain("withSecrets(");
    expect(code).not.toMatch(/client_secret: v\./);
  });

  it("is taken from the config, and never left out of an update", () => {
    const { code } = make(integration, { fields: proven });
    expect(code).toMatch(
      /Config: withSecrets\([^\n]*output\.config[^\n]*, config\?\.Config, \["client_secret"/,
    );
    expect(code).toMatch(/config: checkedSecrets\(params\.Config, \[/);
    expect(code).toContain("read: async (key, _context, params) =>");
    expect(code).toMatch(/Config: \{[^]+?sensitive: /);
  });

  it("is refused in Blood", () => {
    const { plan } = make(integration, { fields: proven });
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
    expect(() => make(b, { fields: proven })).toThrow(
      "Deploy can't protect config.keys[].key",
    );
  });

  it("can be one that only the decisions mark", () => {
    const b = structuredClone(integration);
    const config = b.fields.find((field) => field.name === "config")!;
    config.fields = config.fields!.filter(
      ({ name }) => name !== secrets[1] && name !== secrets[2],
    );
    delete config.fields.find(({ name }) => name === secrets[0])!.sensitive;
    expect(() => make(b, { fields })).toThrow(
      "config.client_secret might be a secret",
    );
    const marked = { secrets: { "config.client_secret": true } };
    expect(() => make(b, { ...marked, fields })).toThrow("membersEvidence");
    const { code } = make(b, { ...marked, fields: proven });
    expect(code).toMatch(/sensitive: \{ path: \["client_secret"\] \}/);
    expect(code).toContain('config?.Config, ["client_secret"])');
  });
});
