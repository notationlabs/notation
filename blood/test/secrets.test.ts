import { execFile } from "node:child_process";
import { globSync } from "node:fs";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";

const packages = join(import.meta.dirname, "../packages");

test("only these files read the text of a secret", async () => {
  const calls: Record<string, number> = {};
  for (const file of globSync("**/*.blood", { cwd: packages }).sort()) {
    if (file.endsWith("_tests.blood")) continue;
    const source = await readFile(join(packages, file), "utf8");
    const found = source.match(/\bexpose\(/g)?.length ?? 0;
    if (found > 0) calls[file] = found;
  }
  // Check where the text goes before you change a number here.
  expect(calls).toEqual({
    // Params in the request to the provider.
    "cli/credentials.blood": 1,
    // The private file that replaces the user's.
    "cli/dotenv_file.blood": 1,
    // Bodies of a login and of a new secret.
    "cli/infisical.blood": 3,
    // The new item, through the input of `op`.
    "cli/one_password.blood": 1,
    // Input of the TypeScript process.
    "cli/stateless_driver.blood": 1,
    "cli/tokens.blood": 1,
    // Digests.
    "cli/track.blood": 4,
    // The registry login, through the input of `curl` and `docker`.
    "notation/cloudflare/resources/container_image.blood": 2,
    // The binding of a Worker.
    "notation/cloudflare/resources/worker_publication.blood": 1,
    // The environment of `curl`.
    "notation/curl.blood": 1,
    // The definition.
    "notation/secret.blood": 1,
  });
});

const secret = "s: notation.Secret";
const leaks = {
  message: `(${secret}) -> str { "Refused $s" }`,
  holder: '(h: Holder) -> str { "Refused ${h}" }',
  log: `(${secret}) { let _ = dbg(s) }`,
  json: `(${secret}) -> str { std.json.encode(s) }`,
  state: `(${secret}) -> std.json.Value { notation.value(s) }`,
  argument: `(${secret}) -> Vec<str> { ["--token", s] }`,
  field: `(${secret}) -> str { s.text.clone() }`,
};

test("the compiler refuses to print or encode a secret", async () => {
  const dir = await mkdtemp(join(tmpdir(), "notation-secret-"));
  try {
    await writeFile(
      join(dir, "workspace.blood"),
      'Workspace {\n    members: ["leak", "notation", "blueprints"]\n}\n',
    );
    await cp(join(packages, "blueprints"), join(dir, "blueprints"), {
      recursive: true,
    });
    // Leaves out the tests, and `verify`, which only the tests need.
    await cp(join(packages, "notation"), join(dir, "notation"), {
      recursive: true,
      filter: (file) => !file.endsWith("_tests.blood"),
    });
    await writeFile(
      join(dir, "notation/package.blood"),
      `Package {
    name: "notation"
    deps: [
        Dep { name: "blueprints", caps: [] },
        Dep { name: "regex", source: .Blood, caps: [] },
    ]
}
`,
    );
    await mkdir(join(dir, "leak"));
    await writeFile(
      join(dir, "leak/package.blood"),
      `Package {
    name: "leak"
    deps: [Dep { name: "notation", source: .Path { path: "../notation" } }]
}
`,
    );
    const functions = Object.entries(leaks).map(
      ([name, rest]) => `pub fn ${name}${rest}`,
    );
    await writeFile(
      join(dir, "leak/leak.blood"),
      [
        "namespace leak",
        "pub struct Holder { pub secret: notation.Secret }",
        `pub fn allowed(${secret}) -> str { s.expose() }`,
        ...functions,
      ].join("\n\n") + "\n",
    );
    const output = await new Promise<string>((resolve) => {
      execFile(
        "blood",
        ["check", "leak"],
        { cwd: dir },
        (_error, stdout, stderr) => resolve(stdout + stderr),
      );
    });
    const refused = [...output.matchAll(/^\[check\].* \(leak\.(\w+)\) at /gm)];
    expect(refused.map((match) => match[1]).sort(), output).toEqual(
      Object.keys(leaks).sort(),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
