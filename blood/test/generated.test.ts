import { execFile } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { expect, test } from "vitest";
import {
  loadBlueprint,
  type Blueprint,
} from "../../packages/codegen/src/blueprint.ts";
import { coverage } from "../../packages/codegen/src/coverage.ts";
import {
  decisions,
  type Decisions,
} from "../../packages/codegen/src/decisions.ts";
import { generate, type Plan } from "../../packages/codegen/src/draft.ts";
import { bloodCode } from "../../packages/codegen/src/generate.ts";
import { copySdk, lockPackages } from "./helpers/sdk";

// The resources in this repo don't use everything that @notation/codegen can
// write in Blood. This compiles what it writes for the other blueprints too.

const repo = join(import.meta.dirname, "../..");
const blueprints = globSync(
  "packages/cloudflare/node_modules/@notation/blueprints-cloudflare/*/*.json",
  { cwd: repo },
)
  .filter((path) => !path.endsWith("/package.json"))
  .map((path) => loadBlueprint(join(repo, path)));
const specs = globSync("packages/cloudflare/src/resources/**/*.resource.json", {
  cwd: repo,
}).map((path) =>
  decisions.parse(JSON.parse(readFileSync(join(repo, path), "utf8"))),
);
const committed = specs.filter((spec) => spec.blood);

const blueprintOf = (spec: Decisions) =>
  blueprints.find(({ id }) => id === spec.blueprint)!;
const source = (plan: Plan) => ({ source: "a test", plan });

/**
 * Runs a command of Blood on the code in a copy of the Blood packages, and
 * returns what it prints if it fails.
 */
async function check(
  files: Map<string, string>,
  command = ["check", "--all-errors"],
): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "notation-generated-"));
  try {
    await copySdk(dir);
    await writeFile(
      join(dir, "workspace.blood"),
      'Workspace { members: ["sdk", "blueprints"] }',
    );
    for (const [path, code] of files) {
      const target = join(
        dir,
        path
          .replace("blood/packages/notation", "sdk")
          .replace("blood/packages/blueprints", "blueprints"),
      );
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, code);
    }
    lockPackages(dir);
    return await promisify(execFile)("blood", command, {
      cwd: dir,
      maxBuffer: 1 << 26,
    }).then(
      () => "",
      (error) => `${error.stdout}${error.stderr}`,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Adds an input that the calls send and return as they do `comment`. */
function addInput(
  blueprint: Blueprint,
  name: string,
  type: string,
  clear: string,
) {
  const comment = blueprint.fields.find(({ name }) => name === "comment")!;
  blueprint.fields.push({
    ...structuredClone(comment),
    name,
    type,
    clearRequest: { ...structuredClone(comment.clearRequest!), value: clear },
  });
  for (const call of blueprint.calls) {
    for (const entries of [call.sends, call.returns]) {
      const entry = entries.find(
        (entry) => "field" in entry && entry.field === "comment",
      );
      if (!entry) continue;
      const copy = JSON.stringify(entry).replaceAll("comment", name);
      entries.push(JSON.parse(copy));
    }
  }
}

test("the resources that codegen can write compile", async () => {
  const plans = committed.map((spec) => generate(blueprintOf(spec), spec).plan);
  const others = [
    ...specs
      .filter((spec) => !spec.blood)
      .map((spec) => generate(blueprintOf(spec), spec).plan),
    ...[...coverage()].flatMap(({ result }) => (result ? [result.plan] : [])),
  ];
  for (const plan of others) {
    try {
      bloodCode([source(plan)], blueprints);
      plans.push(plan);
    } catch {
      // Codegen refuses it.
    }
  }
  // A resource that is added leaves the coverage scan, so this counts the total.
  expect(plans.length).toBeGreaterThan(75);
  expect(await check(bloodCode(plans.map(source), blueprints))).toBe("");
});

test("the values that stand for a list or a map that the app leaves out compile", async () => {
  const id = "cloudflare/tunnels/route";
  const route = structuredClone(blueprints.find((entry) => entry.id === id)!);
  addInput(route, "tags", "list<string>", "[]");
  addInput(route, "labels", "map<string, string>", "{}");
  addInput(route, "groups", "list<string>", "null");
  const plans = committed.map((spec) => {
    if (spec.blueprint !== id) return generate(blueprintOf(spec), spec).plan;
    return generate(route, {
      ...spec,
      fields: {
        ...spec.fields,
        tags: { default: ["$a"], clear: [] },
        labels: { clear: {} },
        groups: { required: true },
      },
    }).plan;
  });
  const files = bloodCode(
    plans.map(source),
    blueprints.map((entry) => (entry.id === id ? route : entry)),
  );
  expect(
    files.get(
      "blood/packages/notation/cloudflare/resources/tunnel_route.blood",
    ),
  ).toContain("blueprints.Nullable<");
  expect(await check(files)).toBe("");
});

test("a call is made again after an error that its blueprint says to retry", async () => {
  const id = "cloudflare/tunnels/route";
  const route = structuredClone(blueprints.find((entry) => entry.id === id)!);
  route.errors.push({ kind: "retry", status: 409, code: "4242" });
  const plans = committed.map(
    (spec) =>
      generate(spec.blueprint === id ? route : blueprintOf(spec), spec).plan,
  );
  const files = bloodCode(
    plans.map(source),
    blueprints.map((entry) => (entry.id === id ? route : entry)),
  );
  files.set("blood/packages/notation/cloudflare/retried_tests.blood", RETRIED);
  expect(
    await check(files, ["test", "sdk/cloudflare/retried_tests.blood"]),
  ).toBe("");
});

const RETRIED = `namespace notation.cloudflare

/// Refuses the first call, and answers the next ones.
priv layer Client.Late(move sent: std.sync.Shared<std.sync.Mutex<u64>>): Client {
    fn send(_call: Call) -> Answer fails { notation.Fault } {
        let n = std.sync.Shared.with_mutex(sent) { mut n =>
            n += 1
            n
        }
        if n == 1 {
            return Answer { status: 409, body: r#"{"success":false,"errors":[{"code":4242,"message":"Not ready"}]}"# }
        }
        Answer { status: 200, body: r#"{"success":true,"result":{"id":"r1","network":"10.0.0.0/8","tunnel_id":"t1","virtual_network_id":"v1","comment":""}}"# }
    }

    fn wait(milliseconds: u64) {}
    fn now() -> std.time.Timestamp { std.time.Timestamp { ns: 0 } }
}

/// Returns the number of calls that an operation makes.
priv fn calls_of(operation: str) -> u64 fails { notation.Fault } {
    let shared = std.sync.Shared.new_mutex(0u64)
    let params: Map<str, std.json.Value> = Map.new()
    for (name, value) in [("AccountId", "a"), ("Network", "10.0.0.0/8"), ("TunnelId", "t1"), ("VirtualNetworkId", "v1")] {
        params.insert(name.clone(), notation.value(value))
    }
    let outputs: Map<str, std.json.Value> = Map.new()
    outputs.insert("RouteId", notation.value("r1"))
    let i = notation.Instance { id: "x", kind: "cloudflare/tunnels/TunnelRoute", params, outputs }
    let ran = provide { Client.Late(std.sync.Shared.share(shared)) } {
        try {
            match operation {
                "create" => { let _ = generated.create(i)? },
                "read" => { let _ = generated.read(i)? },
                "update" => generated.update(i)?,
                _ => generated.delete(i)?,
            }
        }
    }
    let sent = std.sync.Shared.with_mutex(shared) { mut n => n }
    std.sync.Shared.release_mutex(move shared)
    ran?
    sent
}

test "every operation makes its call again" {
    for operation in ["create", "read", "update", "delete"] {
        assert calls_of(operation)? == 2
    }
}
`;
