import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { bloodSdk } from "@notation/blueprints-blood";
import { afterEach, beforeEach, expect, it } from "vitest";
import { bloodResource, callsOf, portablePattern } from "../src/blood.ts";
import { loadBlueprint, type Blueprint } from "../src/blueprint.ts";
import type { Decisions } from "../src/decisions.ts";
import { generate } from "../src/draft.ts";
import { generateBlood } from "../src/generate.ts";

const repo = join(import.meta.dirname, "../../..");
const installed =
  "packages/cloudflare/node_modules/@notation/blueprints-cloudflare";
const resources = "packages/cloudflare/src/resources";
const tunnels = `${resources}/tunnels`;
const read = (path: string, folder = tunnels) =>
  JSON.parse(readFileSync(join(repo, folder, path), "utf8")) as Decisions;
const blueprint = (path: string) =>
  loadBlueprint(join(repo, installed, `${path}.json`));
const route = blueprint("tunnels/route");
const spec = read("tunnel-route.resource.json");

function blood(blueprint: Blueprint, decisions: Decisions) {
  const { plan } = generate(blueprint, decisions);
  const service = blueprint.id.split("/").slice(0, 2).join("/");
  const sdk = bloodSdk({
    blueprints: [blueprint],
    calls: { [service]: callsOf(plan) },
  });
  const { files } = bloodResource(plan, sdk.functions.get(service)!);
  return [...files.values()].join("\n");
}

it("doesn't give a resource the file name of a test, which Blood leaves out of a build", () => {
  const paths = (name: string) => {
    const { plan } = generate(route, { ...spec, name });
    const calls = { "cloudflare/tunnels": callsOf(plan) };
    const sdk = bloodSdk({ blueprints: [route], calls });
    const { files, module } = bloodResource(
      plan,
      sdk.functions.get("cloudflare/tunnels")!,
    );
    return { module, files: [...files.keys()] };
  };
  expect(paths("RouteTest")).toEqual({
    module: "route_test",
    files: [
      "cloudflare/tunnels/route_test_resource.blood",
      "cloudflare/resources/route_test_resource.blood",
    ],
  });
  expect(paths("RouteTests").files[0]).toBe(
    "cloudflare/tunnels/route_tests_resource.blood",
  );
  expect(paths("RouteTester").files[0]).toBe(
    "cloudflare/tunnels/route_tester.blood",
  );
});

it("sends the value that clears an option, and reads null as its default", () => {
  const code = blood(
    blueprint("tunnels/hostname-route"),
    read("tunnel-hostname-route.resource.json"),
  );
  expect(code).toContain(
    'comment: .Some(notation.cloudflare.param(i, "Comment").as_str() ?? "")',
  );
  expect(code).toContain('notation.value(found.comment ?? "")');
});

it("counts only a 404 that the blueprint doesn't explain as missing", () => {
  const b = structuredClone(route);
  const call = b.calls.find((call) => call.name.startsWith("GET "))!;
  b.errors = b.errors!.filter(
    (error) => error.kind !== "not found" || !error.calls?.includes(call.name),
  );
  expect(blood(b, spec)).toContain(
    "if error.matched.is_none() && error.status == .Some(404) {",
  );
});

it("makes a call again only if its blueprint lists an error to retry", () => {
  const b = structuredClone(route);
  const retry = { kind: "retry" as const, status: 409, code: "1" };
  const [create, update] = ["POST ", "PATCH "].map(
    (method) => b.calls.find((call) => call.name.startsWith(method))!.name,
  );
  // The layer that sends the requests handles a 429 of any call.
  b.errors!.push(
    { kind: "retry", status: 429 },
    { ...retry, calls: [create!] },
  );
  const code = blood(b, spec);
  expect(code).toContain(
    "needs { blueprints.cloudflare.Http, notation.cloudflare.Client }",
  );
  expect(code).toContain(
    [
      "    let reply = notation.cloudflare.create_with_retries() {",
      "        try blueprints.cloudflare.tunnels.create_route(.{",
      '            account_id: i.text("AccountId"),',
    ].join("\n"),
  );
  expect(code.split("with_retries(")).toHaveLength(2);

  b.errors!.push({ ...retry, calls: [update!] });
  expect(blood(b, spec)).toContain(
    "let _ = notation.cloudflare.with_retries() {",
  );
});

it("keeps the values of an enum that aren't in kebab case", () => {
  const b = structuredClone(route);
  const comment = b.fields.find((field) => field.name === "comment")!;
  comment.type = "enum";
  comment.values = ["lets_encrypt", "in-house"];
  const enumSpec = {
    ...spec,
    fields: { ...spec.fields, comment: { required: true as const } },
  };
  expect(blood(b, enumSpec)).toContain(
    [
      "{",
      '    @std.Json(rename: "lets_encrypt")',
      "    LetsEncrypt",
      "    InHouse",
      "}",
    ].join("\n"),
  );
  comment.values = ["1.0", "1.1"];
  expect(() => blood(b, enumSpec)).toThrow("can't be variants");
});

/** Returns the decisions of a resource that has none yet. */
function decisions(id: string, fields: Decisions["fields"]): Decisions {
  return {
    blueprint: id,
    level: "standard",
    deletes: false,
    keyFields: [],
    omitRequests: [],
    omitFields: [],
    omitEvidence: {},
    sendBack: {},
    emptyWhenUnset: {},
    exclusive: [],
    documents: {},
    unordered: {},
    secrets: {},
    sendValues: [],
    blocksDeleteOf: {},
    laterReadEvidence: {},
    outputs: [],
    fields,
  };
}

const policy = blueprint("ai-gateway/policy");
const policySpec = read(
  "ai-gateway-policy.resource.json",
  `${resources}/ai-gateway`,
);

it("gives an object with a discriminator an enum with a variant for each value", () => {
  const code = blood(policy, policySpec);
  expect(code).toContain('@std.Json(tag: "type", rename_all: "kebab-case")');
  // `amount` goes only with `limit`, which needs it. `no-limit` takes nothing.
  const action = code.split("pub enum AiGatewayPolicyAction {")[1]!;
  expect(action).toMatch(/^\n    NoLimit\n    Block \{[^}]*\}\n    Limit \{/);
  expect(action.split("    Limit {")[1]).toMatch(/^ {8}amount: f64$/m);
  expect(action.split("    Limit {")[0]).not.toContain("amount");
  expect(code).toContain("pub action: AiGatewayPolicyAction\n");
});

it("converts a list of objects before the call, and back after a read", () => {
  const code = blood(
    blueprint("ai-gateway/dataset"),
    read("ai-gateway-dataset.resource.json", `${resources}/ai-gateway`),
  );
  expect(code).toContain("pub filters: Vec<AiGatewayDatasetFilters>\n");
  expect(code).toContain("pub value: Vec<std.json.Value>\n");
  const create = code.split("pub fn create(")[1]!;
  expect(create.indexOf("let sent_filters =")).toBeLessThan(
    create.indexOf("create_dataset("),
  );
  // A required input that isn't text can be missing, so it fails before the call too.
  expect(create.indexOf("let sent_enable =")).toBeLessThan(
    create.indexOf("create_dataset("),
  );
  expect(code).toContain(
    "notation.value([read_filters(item) for item in value])",
  );
});

it("copies an optional member of any JSON type without a check that can fail", () => {
  const rule = blueprint("page-rules/page-rule");
  const code = blood(rule, {
    ...decisions(rule.id, {
      zone_id: { external: true },
      actions: { required: true },
      targets: { required: true },
    }),
    updateCall: "PUT /zones/{zone_id}/pagerules/{pagerule_id}",
  });
  expect(code).toMatch(
    /member\(from, "value"\)\) \{ value => value\.clone\(\) \},/,
  );
});

it("takes a map, and a list of references", () => {
  const monitor = blueprint("load-balancers/monitor");
  const code = blood(monitor, {
    ...decisions(monitor.id, { probe_zone: { external: true } }),
    updateCall:
      "PUT /accounts/{account_id}/load_balancers/monitors/{monitor_id}",
  });
  expect(code).toContain(
    "pub header: Option<Map<str, std.json.Value>> = .None\n",
  );
  expect(code).toContain('nested.map_in(value, "header")');
  expect(code).toContain("nested.json_map(value)");

  const view = blueprint("dns/internal-view");
  expect(
    blood(
      view,
      decisions(view.id, {
        name: { required: true },
        zones: { required: true, external: true },
      }),
    ),
  ).toContain("pub zones: Vec<notation.Reference>\n");
});

it("sends and compares a list as JSON when the app leaves it out", () => {
  const b = structuredClone(route);
  const comment = b.fields.find((field) => field.name === "comment")!;
  comment.type = "list<string>";
  comment.clearRequest!.value = "[]";
  const code = blood(b, {
    ...spec,
    fields: { ...spec.fields, comment: { default: ["$a"], clear: [] } },
  });
  expect(code).toContain(
    String.raw`defaults.insert("Comment", notation.cloudflare.nested.json("[\"$$a\"]"))`,
  );
  expect(code).toContain('nested.param_or(i, "Comment", "[]")');
});

it("disables the replacement of an untested resource", () => {
  const code = blood(route, { ...spec, level: "untested" });
  expect(code).toContain("        untested: true,\n");
  expect(code).toContain("/// Untested. Replacement is disabled.\n");
  expect(blood(route, spec)).not.toContain("untested");
});

it("refuses a move to another account without a reason in the decisions", () => {
  const { account_id: _, ...fields } = spec.fields;
  expect(blood(route, { ...spec, fields })).toContain(
    'keeps.insert("AccountId", "Restore CLOUDFLARE_ACCOUNT_ID.',
  );
});

it("refuses an object whose members the SDK can't send", () => {
  const { plan } = generate(policy, policySpec);
  const sdk = bloodSdk({
    blueprints: [policy],
    calls: { "cloudflare/ai-gateway": callsOf(plan) },
  }).functions.get("cloudflare/ai-gateway")!;
  const update = sdk.get(plan.operations.update!.call.name)!;
  update.input!.members!.get("action")!.type.members!.delete("window");
  expect(() => bloodResource(plan, sdk)).toThrow(
    "the update without action.window, which an app can give",
  );
});

it.each<[string, (b: Blueprint, s: Decisions) => void]>([
  ["deletionRefused", (_, s) => (s.deletionRefused = "Remove its clients.")],
  [
    "blocksDeleteOf",
    (_, s) => (s.blocksDeleteOf = { "cloudflare/r2/R2Bucket": "It does." }),
  ],
  ["outputs other than the key", (_, s) => (s.outputs = ["created_at"])],
  ["null as the default", (_, s) => (s.fields.comment = { default: null })],
  [
    "of the type json",
    (b) => (b.fields.find((field) => field.name === "comment")!.type = "json"),
  ],
])("refuses what it can't write in Blood: %s", (reason, change) => {
  const blueprint = structuredClone(route);
  const decisions = structuredClone(spec);
  change(blueprint, decisions);
  expect(() => blood(blueprint, decisions)).toThrow(reason);
});

it("rewrites a pattern so that it means the same in Blood", () => {
  expect(portablePattern(String.raw`^\d+[\w-.[]\.(?:a|b).$`)).toBe(
    String.raw`^[0-9]+[_A-Za-z0-9-.\[]\.(?:a|b)[^\r\n]\z`,
  );
  for (const pattern of [
    String.raw`\s`,
    String.raw`[.-\w]`,
    "[]",
    "(?<n>a)",
    "é",
  ]) {
    expect(() => portablePattern(pattern)).toThrow("Blood can");
  }
});

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "generate-blood-"));
  for (const path of [installed, tunnels]) {
    mkdirSync(join(dir, dirname(path)), { recursive: true });
  }
  symlinkSync(join(repo, installed), join(dir, installed));
  mkdirSync(join(dir, tunnels));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it("writes the resources that opt in, and removes them when they opt out", () => {
  const file = join(dir, tunnels, "tunnel-route.resource.json");
  const code = join(
    dir,
    "blood/packages/notation/cloudflare/tunnels/tunnel_route.blood",
  );
  const { blood: _, ...without } = spec;
  writeFileSync(file, JSON.stringify(without));
  expect(generateBlood(dir, false)()).toEqual([]);

  writeFileSync(file, JSON.stringify(spec));
  expect(() => generateBlood(dir, true)).toThrow("Out of date");
  expect(existsSync(code)).toBe(false);
  generateBlood(dir, false)();
  expect(readFileSync(code, "utf8")).toContain("pub fn tunnel_route(");
  expect(generateBlood(dir, true)()).toEqual([]);

  writeFileSync(file, JSON.stringify(without));
  expect(() => generateBlood(dir, true)).toThrow("Out of date");
  generateBlood(dir, false)();
  expect(existsSync(code)).toBe(false);
});

it("leaves hand-written Blood alone", () => {
  const code = join(
    dir,
    "blood/packages/notation/cloudflare/tunnels/tunnel_route.blood",
  );
  mkdirSync(dirname(code), { recursive: true });
  writeFileSync(code, "namespace notation.cloudflare\n");
  writeFileSync(
    join(dir, tunnels, "tunnel-route.resource.json"),
    JSON.stringify(spec),
  );
  expect(() => generateBlood(dir, false)).toThrow("hand-written");
  expect(readFileSync(code, "utf8")).toBe("namespace notation.cloudflare\n");
});
