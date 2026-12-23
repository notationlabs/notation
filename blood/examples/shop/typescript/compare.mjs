// Plans the TypeScript shop and the Blood shop, and prints where they differ.
// First run `pnpm install` and `pnpm turbo build --filter=@notation/cli...
// --filter=@notation/aws --filter=@notation/cloudflare` in the repo.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

const HERE = import.meta.dirname;
const BLOOD = path.resolve(HERE, "../../..");
const REPO = path.dirname(BLOOD);
const COPY = path.join(BLOOD, ".out/typescript");
const plan = ["plan", "--json", "--stage", "compare"];

// The app is not in the pnpm workspace, so it gets its own links to packages.
fs.rmSync(COPY, { recursive: true, force: true });
fs.cpSync(HERE, COPY, { recursive: true });
const link = (name, target) => {
  const at = path.join(COPY, "node_modules", name);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.symlinkSync(path.join(REPO, target), at);
};
for (const name of ["aws", "cli", "cloudflare", "core"]) {
  link(`@notation/${name}`, `packages/${name}`);
}
link("tsconfig", "packages/tsconfig");
link("valibot", "examples/sqs/node_modules/valibot");

// The first plan of a stage makes no cloud calls, so these are never used.
const env = {
  PATH: process.env.PATH,
  HOME: COPY,
  AWS_REGION: "eu-west-2",
  AWS_ACCESS_KEY_ID: "none",
  AWS_SECRET_ACCESS_KEY: "none",
  CLOUDFLARE_ACCOUNT_ID: "none",
  CLOUDFLARE_API_TOKEN: "none",
};
const cli = path.join(REPO, "packages/cli/dist/index.js");
const nodes = (program, args, options) =>
  JSON.parse(
    execFileSync(program, args, { ...options, stdio: ["ignore", "pipe", "ignore"] }),
  ).nodes;
const typescript = nodes("node", [cli, ...plan], { cwd: COPY, env });
const blood = nodes(path.join(BLOOD, ".out/notation"), plan, {
  cwd: path.dirname(HERE),
  env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: env.CLOUDFLARE_ACCOUNT_ID },
});

const missing = new Map();
for (const id of new Set([...typescript, ...blood].map((node) => node.id))) {
  const a = typescript.find((node) => node.id === id);
  const b = blood.find((node) => node.id === id);
  if (!a || !b) {
    console.log(`${id} is only in ${a ? "TypeScript" : "Blood"}`);
    continue;
  }
  for (const key of ["type", "decision", "dependsOn"]) {
    if (!isDeepStrictEqual(a[key], b[key])) console.log(id, key, a[key], b[key]);
  }
  for (const name of new Set([...Object.keys(a.params), ...Object.keys(b.params)])) {
    if (isDeepStrictEqual(a.params[name], b.params[name])) continue;
    if (name in b.params) console.log(id, name, a.params[name], b.params[name]);
    // A param that is unknown as a whole can be one that the app doesn't set.
    else if (!a.params[name].$unknown) {
      missing.set(a.type, (missing.get(a.type) ?? new Set()).add(name));
    }
  }
}
console.log(`${typescript.length} resources in TypeScript, ${blood.length} in Blood`);
for (const [type, names] of missing) {
  console.log(`not in Blood yet: ${type} ${[...names].join(", ")}`);
}
