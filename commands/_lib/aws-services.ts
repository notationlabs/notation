import { execFileSync } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { format } from "prettier";
import {
  awsBlueprints,
  optionalClient,
  serviceNames,
} from "../../packages/codegen/src/services.ts";

const packageDir = "packages/aws";

/**
 * Adds optional services to `@notation/aws`. Resource jobs then only add files
 * in the directories of their services. Returns the services that it added.
 */
export async function addAwsServices(services: string[]): Promise<string[]> {
  const file = path.join(packageDir, "package.json");
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  // Refuses a service whose folder another one has.
  for (const service of services) serviceNames("aws", service);
  const added = [...new Set(services)].sort().filter((service) => {
    if (manifest.dependencies[awsBlueprints(service)]) {
      throw new Error(`${service} is already included in @notation/aws`);
    }
    return !manifest.peerDependencies?.[awsBlueprints(service)];
  });

  // Every package is looked up first, so that a wrong name changes no file.
  const found = await Promise.all(
    added.map(async (service) => ({
      name: awsBlueprints(service),
      version: await latestVersion(awsBlueprints(service)),
    })),
  );
  const missing = found.filter(({ version }) => !version);
  if (missing.length) {
    throw new Error(
      `Not on npm: ${missing.map(({ name }) => name).join(", ")}`,
    );
  }
  const ranges = Object.fromEntries(
    found.map(({ name, version }) => [name, `^${version}`]),
  );
  const optional = Object.fromEntries(
    found.map(({ name }) => [name, { optional: true }]),
  );
  manifest.peerDependencies = sorted(manifest.peerDependencies, ranges);
  manifest.peerDependenciesMeta = sorted(
    manifest.peerDependenciesMeta,
    optional,
  );
  // The build, the tests and the generator need the packages too.
  manifest.devDependencies = sorted(manifest.devDependencies, ranges);
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  execFileSync("pnpm", ["install", "--no-frozen-lockfile"], {
    stdio: "inherit",
  });

  // Also completes a service whose client is missing after a failed run.
  for (const service of new Set(services)) {
    const { folder } = serviceNames("aws", service);
    const target = path.join(packageDir, "src/resources", folder, "client.ts");
    if (existsSync(target)) continue;
    mkdirSync(path.dirname(target), { recursive: true });
    const code = optionalClient(service, anyBlueprint(service));
    writeFileSync(target, await format(code, { parser: "typescript" }));
  }
  return added;
}

async function latestVersion(name: string): Promise<string | undefined> {
  const response = await fetch(`https://registry.npmjs.org/${name}/latest`);
  if (response.status === 404) return undefined;
  if (!response.ok) {
    throw new Error(`npm answered ${response.status} for ${name}`);
  }
  return (await response.json()).version;
}

/** Every blueprint of a service names the same client class. */
function anyBlueprint(service: string) {
  const dir = path.join(packageDir, "node_modules", awsBlueprints(service));
  const [name] = globSync("*.json", { cwd: dir }).filter(
    (entry) => entry !== "package.json",
  );
  if (!name) throw new Error(`${awsBlueprints(service)} has no blueprint`);
  return JSON.parse(readFileSync(path.join(dir, name), "utf8"));
}

function sorted<T>(
  before: Record<string, T> | undefined,
  added: Record<string, T>,
): Record<string, T> {
  return Object.fromEntries(
    Object.entries({ ...before, ...added }).sort(([a], [b]) =>
      a < b ? -1 : 1,
    ),
  );
}
