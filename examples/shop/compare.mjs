// Build both shops against empty stores. A local preview omits the files
// that package the Lambda and Worker code.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

const repo = path.resolve(import.meta.dirname, "../..");
const blood = path.join(repo, "blood");
const cli = path.join(repo, "packages/cli/dist/index.js");
const nativeCli = path.join(blood, ".out/notation");
for (const file of [cli, nativeCli]) {
  if (!fs.existsSync(file)) {
    throw new Error(`Build ${file} first. See blood/docs/core/quickstart.md.`);
  }
}
const temp = fs.mkdtempSync(path.join(blood, ".out/compare-"));

function plan(language, cwd, program, args) {
  const { nodes } = JSON.parse(
    execFileSync(program, [...args, "--json", "--stage", "compare"], {
      cwd,
      stdio: ["ignore", "pipe", "inherit"],
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NOTATION_DATABASE_PATH: path.join(temp, `${language}.db`),
        AWS_REGION: "eu-west-2",
        AWS_ACCESS_KEY_ID: "none",
        AWS_SECRET_ACCESS_KEY: "none",
        AWS_EC2_METADATA_DISABLED: "true",
        CLOUDFLARE_ACCOUNT_ID: "none",
        CLOUDFLARE_API_TOKEN: "none",
      },
    }),
  );
  return new Map(nodes.map((node) => [node.id, node]));
}

function buildDifference(id, key) {
  if (id.endsWith(":zip")) {
    return ["sourceFilePath", "sourceSha256", "filePath"].includes(key);
  }
  if (id.endsWith(":code")) {
    return ["sourceSha256", "filePath"].includes(key);
  }
  return (
    id.startsWith("lambda:") &&
    ["Handler", "Runtime", "Architectures"].includes(key)
  );
}

function compare(ts, native) {
  console.log(`${ts.size} resources in TypeScript, ${native.size} in Blood`);
  if (!ts.size && !native.size) {
    throw new Error("Both plans are empty.");
  }
  for (const id of new Set([...ts.keys(), ...native.keys()])) {
    const a = ts.get(id);
    const b = native.get(id);
    if (!a || !b) {
      console.error(`${id} is only in ${a ? "TypeScript" : "Blood"}`);
      process.exitCode = 1;
      continue;
    }
    for (const key of ["type", "decision", "dependsOn", "group"]) {
      if (!isDeepStrictEqual(a[key], b[key])) {
        console.error(id, key, a[key], b[key]);
        process.exitCode = 1;
      }
    }
    for (const key of new Set([
      ...Object.keys(a.params),
      ...Object.keys(b.params),
    ])) {
      if (!isDeepStrictEqual(a.params[key], b.params[key])) {
        if (buildDifference(id, key)) {
          console.log(id, key, a.params[key], b.params[key]);
        } else {
          console.error(id, key, a.params[key], b.params[key]);
          process.exitCode = 1;
        }
      }
    }
  }
}

try {
  const ts = plan("typescript", import.meta.dirname, process.execPath, [
    cli,
    "plan",
  ]);
  const native = plan("blood", path.join(blood, "examples/shop"), nativeCli, [
    "plan",
    "--live",
    "--config",
    "package.blood",
  ]);
  compare(ts, native);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
