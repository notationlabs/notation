import { execFileSync } from "node:child_process";
import {
  existsSync,
  globSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { format } from "prettier";
import { providerClient } from "../../packages/codegen/src/services.ts";

/** The parts of a Blueprints package's `provider.json` that notation reads. */
type Provider = {
  name: string;
  credentials: Record<string, { env: string; optional?: true }>;
};

/**
 * Writes the files of a provider package that don't exist yet, and registers
 * the package for releases. Resource jobs then only add files of their own
 * services. Returns the files that it wrote.
 */
export async function addProvider(
  id: string,
  blueprints?: string,
): Promise<string[]> {
  if (id === "aws" || id === "cloudflare") {
    throw new Error(`@notation/${id} is maintained by hand.`);
  }
  const dir = path.join("packages", id);
  const manifestFile = path.join(dir, "package.json");
  const dependency = `@notation/blueprints-${id}`;
  const written: string[] = [];
  const write = async (file: string, source: string) => {
    if (existsSync(file)) return;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, await format(source, { filepath: file }));
    written.push(file);
  };

  if (!existsSync(manifestFile) || blueprints) {
    const range = blueprints
      ? // pnpm would resolve a relative path from the new package.
        blueprints.replace(
          /^file:(.+)/,
          (_, file) => `file:${path.resolve(file)}`,
        )
      : await latestRange(dependency);
    const before = existsSync(manifestFile)
      ? readFileSync(manifestFile, "utf8")
      : undefined;
    const manifest = before ? JSON.parse(before) : newManifest(id);
    manifest.dependencies[dependency] = range;
    mkdirSync(dir, { recursive: true });
    writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    written.push(manifestFile);
    try {
      execFileSync(
        "pnpm",
        ["install", "--no-frozen-lockfile", "--filter", "!@notation/docs-site"],
        { stdio: "inherit" },
      );
    } catch (error) {
      // `pnpm exec` checks the dependencies first, so a manifest that can't be
      // installed would stop every later command, also a retry of this one.
      if (before) writeFileSync(manifestFile, before);
      else rmSync(manifestFile);
      throw error;
    }
  }

  const installed = path.join(dir, "node_modules", dependency);
  const provider: Provider = JSON.parse(
    readFileSync(path.join(installed, "provider.json"), "utf8"),
  );

  await write(
    path.join(dir, "tsconfig.json"),
    `{ "extends": "tsconfig/base.json", "compilerOptions": { "types": ["node"], "paths": { "src/*": ["./src/*"] } } }`,
  );
  await write(path.join(dir, "tsdown.config.ts"), buildConfig);
  await write(path.join(dir, "turbo.json"), turboConfig(id, provider));
  await write(path.join(dir, "src/resources/index.ts"), "export {};");
  await write(path.join(dir, "test/e2e.ts"), testHelpers(id, provider));
  await write(`docs/providers/${id}/overview.md`, overview(id, provider));
  for (const service of servicesOf(installed)) {
    await write(
      path.join(dir, "src/api", `${service.id}.ts`),
      providerClient(id, service.id, service),
    );
  }
  if (
    register(
      "release.config.ts",
      "const framework: ReleasePackage[] = [\n",
      `  { file: "packages/${id}/package.json", build },\n`,
    )
  ) {
    written.push("release.config.ts");
  }
  if (
    register(
      "pnpm-workspace.yaml",
      "minimumReleaseAgeExclude:\n",
      `  - '${dependency}'\n`,
    )
  ) {
    written.push("pnpm-workspace.yaml");
  }
  if (
    register(
      "packages/cli/src/render/provider.ts",
      "const names: Record<string, string> = {\n",
      `  ${/^[a-z]+$/.test(id) ? id : JSON.stringify(id)}: ${JSON.stringify(provider.name)},\n`,
    )
  ) {
    written.push("packages/cli/src/render/provider.ts");
  }
  // State has the IDs that these lists shorten, so a package is only ever added.
  // Packages outside this repository also have names such as
  // `@notation/factory-github`, and their IDs keep the scope.
  if (
    register(
      "packages/resource/src/resource-id.ts",
      "  switch (name) {\n",
      `    case "@notation/${id}":\n`,
    )
  ) {
    written.push("packages/resource/src/resource-id.ts");
  }
  if (
    register(
      "blood/packages/cli/identifiers.blood",
      "let known: Vec<str> = [",
      `"${id}", `,
    )
  ) {
    written.push("blood/packages/cli/identifiers.blood");
  }
  return written;
}

/** Inserts an entry at the start of a list, unless the file has it. */
function register(file: string, start: string, entry: string): boolean {
  const source = readFileSync(file, "utf8");
  if (source.includes(entry.trim())) return false;
  if (!source.includes(start)) {
    throw new Error(`${file} has no line ${start.trim()}`);
  }
  writeFileSync(
    file,
    source.replace(start, () => start + entry),
  );
  return true;
}

/** Every blueprint of a service names the same client class. */
function servicesOf(installed: string): { id: string; service: string }[] {
  const services = new Map<string, string>();
  for (const file of globSync("*/*.json", { cwd: installed }).sort()) {
    const { id, service } = JSON.parse(
      readFileSync(path.join(installed, file), "utf8"),
    );
    if (id) services.set(path.dirname(file), service);
  }
  return [...services].map(([id, service]) => ({ id, service }));
}

async function latestRange(name: string): Promise<string> {
  const response = await fetch(`https://registry.npmjs.org/${name}/latest`);
  if (!response.ok) {
    throw new Error(`npm answered ${response.status} for ${name}`);
  }
  return `^${(await response.json()).version}`;
}

function newManifest(id: string) {
  const { version } = JSON.parse(
    readFileSync("packages/resource/package.json", "utf8"),
  );
  const core = JSON.parse(
    readFileSync("packages/cloudflare/package.json", "utf8"),
  ).dependencies;
  const e2e = "vitest run --root ../.. --config vitest.e2e.config.ts";
  return {
    type: "module",
    name: `@notation/${id}`,
    version,
    repository: {
      type: "git",
      url: "git+https://github.com/notationlabs/notation.git",
      directory: `packages/${id}`,
    },
    sideEffects: false,
    exports: {
      "./resources": {
        types: "./dist/resources/index.d.ts",
        default: "./dist/resources/index.js",
      },
    },
    files: ["dist"],
    scripts: {
      build: "tsdown",
      dev: "tsdown --watch",
      typecheck: "tsc --noEmit",
      "test:e2e": `${e2e} --passWithNoTests --dir .`,
    },
    dependencies: {
      "@notation/blueprints-core": core["@notation/blueprints-core"],
      "@notation/core": "workspace:*",
      "@notation/resource": "workspace:*",
      valibot: core.valibot,
    } as Record<string, string>,
    devDependencies: {
      "@notation/reconciler": "workspace:*",
      "@types/node": "^22.20.5",
    },
  };
}

const buildConfig = `
  import { defineConfig } from "tsdown";

  export default defineConfig({
    entry: { "resources/index": "src/resources/index.ts" },
    format: "esm",
    platform: "node",
    dts: { sourcemap: false },
    sourcemap: false,
    fixedExtension: false,
  });
`;

const variables = ({ credentials }: Provider) =>
  Object.values(credentials).map(({ env }) => env);

/** A provider that accepts one of several credentials marks each as optional. */
const allOptional = ({ credentials }: Provider) =>
  Object.values(credentials).every(({ optional }) => optional);

const accountVariable = (id: string) =>
  `NOTATION_E2E_${id.toUpperCase().replace(/-/g, "_")}_ACCOUNT`;

const turboConfig = (id: string, provider: Provider) =>
  JSON.stringify({
    extends: ["//"],
    tasks: {
      "test:e2e": {
        env: [accountVariable(id)],
        passThroughEnv: variables(provider),
      },
    },
  });

function testHelpers(id: string, { name, credentials }: Provider): string {
  const all = Object.values(credentials);
  const required = all.filter(({ optional }) => !optional);
  const names = (list: typeof all) => JSON.stringify(list.map((c) => c.env));
  const account = accountVariable(id);
  return `
    import { randomBytes } from "node:crypto";
    import { describe } from "vitest";

    /**
     * The ${name} account that the tests can change. It has a variable of its own,
     * so that a token in the shell alone never runs the tests against the account
     * of whoever has that token.
     */
    export const account = process.env.${account}!;

    const isSet = (name: string) => Boolean(process.env[name]);
    const hasCredentials = ${names(required.length ? required : all)}.${required.length ? "every" : "some"}(isSet);

    /** A \`describe\` that is skipped without the account or its credentials. */
    export function describeE2e(name: string, tests: () => void): void {
      describe.skipIf(!account || !hasCredentials)(name, tests);
    }

    /**
     * Starts the name of everything that a test file creates, so that leftovers
     * can be found and two runs don't collide.
     */
    export const runPrefix = \`ne2e-\${randomBytes(3).toString("hex")}\`;
  `;
}

const overview = (id: string, provider: Provider) => `# ${provider.name}

Install \`@notation/${id}\` to manage ${provider.name} resources.

\`\`\`sh
npm install @notation/${id}
\`\`\`

## Credentials

${
  allOptional(provider)
    ? "Set one of these environment variables:"
    : "Deploy reads these environment variables:"
}

${Object.values(provider.credentials)
  .map(
    ({ env, optional }) =>
      `- \`${env}\`${optional && !allOptional(provider) ? " (optional)" : ""}`,
  )
  .join("\n")}
`;
