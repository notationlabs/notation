import { existsSync, globSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isResourceClass } from "@notation/resource";
import { optionalPackage } from "src/resources/utils/optional-package";

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (file: string) => readFileSync(root + file, "utf8");
const manifest = JSON.parse(read("package.json"));
const prefix = "@notation/blueprints-aws-";
const packages = Object.keys(manifest.peerDependencies);
const services = packages.map((name) => name.slice(prefix.length));

it("lists the package of an optional service as an optional peer", () => {
  for (const name of packages) {
    expect(name.startsWith(prefix), name).toBe(true);
    expect(manifest.dependencies).not.toHaveProperty([name]);
    expect(manifest.peerDependenciesMeta[name]).toEqual({ optional: true });
    expect(manifest.devDependencies[name]).toBe(
      manifest.peerDependencies[name],
    );
  }
  const clients = globSync("src/resources/*/client.ts", { cwd: root });
  expect(clients.map((file) => file.split("/")[2]).sort()).toEqual(
    [...services].sort(),
  );
});

it("loads an optional service only from its own directory", () => {
  for (const file of globSync("src/**/*.ts", { cwd: root })) {
    const own = services.find((service) =>
      file.startsWith(`src/resources/${service}/`),
    );
    const specifiers = [
      ...read(file).matchAll(/(?:from|import)\s*\(?\s*"([^"]+)"/g),
    ].map(([, specifier]) => specifier!);
    for (const service of services) {
      if (service === own) continue;
      const loads = specifiers.filter((specifier) =>
        new RegExp(
          `^(${prefix}|src/resources/|\\./|\\.\\./)${service}(/|$)`,
        ).test(specifier),
      );
      expect(loads, file).toEqual([]);
    }
  }
});

// A static import of the package fails before the error that says what to
// install.
it("imports only types from the package with a static import", () => {
  for (const service of services) {
    const files = globSync(`src/resources/${service}/*.ts`, { cwd: root });
    for (const file of files) {
      expect(read(file), file).not.toMatch(
        new RegExp(`(import|export) (?!type )[^;]*from "${prefix}${service}`),
      );
    }
  }
});

it.each(
  services.filter((s) => existsSync(`${root}src/resources/${s}/index.ts`)),
)("exports resources from %s that name its subpath", async (service) => {
  const exports = await import(`../../src/resources/${service}/index.ts`);
  const classes = Object.values<unknown>(exports).filter(isResourceClass);
  expect(classes.length).toBeGreaterThan(0);
  for (const Resource of classes) {
    expect(Resource.provider).toBe(`@notation/aws/resources/${service}`);
  }
});

describe("optionalPackage", () => {
  const fails = (message: string) => async () => {
    throw Object.assign(new Error(message), { code: "ERR_MODULE_NOT_FOUND" });
  };
  const name = `${prefix}codeconnections`;

  it("says what to install", async () => {
    const missing = fails(`Cannot find package '${name}' imported from /app`);
    await expect(optionalPackage("codeconnections", missing)).rejects.toThrow(
      `npm install "${name}@${manifest.peerDependencies[name]}"`,
    );
  });

  it("keeps the error of a package that is installed but broken", async () => {
    const message = `Cannot find package '@aws-sdk/x' imported from /app/${name}/dist/index.js`;
    await expect(
      optionalPackage("codeconnections", fails(message)),
    ).rejects.toThrow(message);
  });
});
