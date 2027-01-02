import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  diffParams,
  type BaseResource,
  type ResourceClass,
} from "@notation/resource";
import { beforeAll, expect, it, vi } from "vitest";

// A replace deletes the resource, which nobody expects of a tag. This covers
// each resource of each package, generated or written by hand.

const packages = fileURLToPath(new URL("../../", import.meta.url));
const providers = ["1password", "aws", "cloudflare", "infisical", "std"];

/** Params with such a name that aren't the tags of a resource. */
const notTags = ["PropagateTags"];
const isTags = (name: string) =>
  /(tags|tags?list|tagset|tagspecifications)$/i.test(name) &&
  !notTags.includes(name);

const classes: ResourceClass<any>[] = [];
beforeAll(async () => {
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "account");
  const found = new Set<ResourceClass<any>>();
  for (const provider of providers) {
    const dir = join(packages, provider, "src");
    const files = readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((file) => file.endsWith(".ts") && !file.endsWith(".d.ts"))
      .map((file) => join(dir, file))
      .filter((file) => /\.defineSchema\b/.test(readFileSync(file, "utf8")));
    for (const file of files) {
      const exported = Object.values(await import(pathToFileURL(file).href));
      const own = exported.filter(
        (value: any): value is ResourceClass<any> =>
          typeof value === "function" && value.schema && value.type,
      );
      expect(own, `resource classes in ${file}`).not.toEqual([]);
      for (const Resource of own) found.add(Resource);
    }
  }
  classes.push(...found);
}, 180_000);

it("never replaces a tested resource after a changed tag", () => {
  const replaced: string[] = [];
  let checked = 0;
  for (const Resource of classes) {
    const resource: BaseResource = new Resource("x", { config: {} } as any);
    for (const [name, item] of Object.entries(resource.schema)) {
      if (item.propertyType !== "param" || !isTags(name)) continue;
      checked++;
      const { replaceFields } = diffParams(
        resource.schema,
        { [name]: { team: "a" } },
        { [name]: { Team: "a" } },
        { canUpdate: Boolean(resource.update) },
      );
      if (!replaceFields.length) continue;
      // Deploy never replaces an untested resource. `rejectReplace` isn't
      // enough, because a tag that someone changed outside deploy would make
      // each deploy fail.
      if (!resource.untested) replaced.push(`${Resource.type} ${name}`);
    }
  }
  expect(replaced).toEqual([]);
  expect(checked).toBeGreaterThan(700);
});
