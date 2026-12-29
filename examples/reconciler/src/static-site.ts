import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { isErrorWithCode } from "@notation/utils";

type StaticSiteApi = {
  Key: { siteDirectory: string };
  CreateParams: { siteDirectory: string; html: string };
  UpdateParams: { siteDirectory: string; html: string };
  ReadResult: { html: string };
};

const staticSite = resource<StaticSiteApi>({
  type: "local/site/static",
  provider: "reconciler-example",
  deletes: "site files",
});

export const StaticSite = staticSite
  .defineSchema({
    siteDirectory: {
      propertyType: "param",
      presence: "required",
      value: v.string(),
      primaryKey: true,
    },
    html: {
      propertyType: "param",
      presence: "required",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async ({ siteDirectory, html }) => {
      await mkdir(siteDirectory, { recursive: true });
      await writeFile(path.join(siteDirectory, "index.html"), html, "utf8");
    },
    read: async ({ siteDirectory }) => {
      try {
        const html = await readFile(
          path.join(siteDirectory, "index.html"),
          "utf8",
        );
        return { html };
      } catch (error) {
        if (isErrorWithCode(error, "ENOENT")) {
          throw new ResourceNotFoundError("Static site was not found", {
            cause: error,
          });
        }
        throw error;
      }
    },
    update: async (_key, _patch, { siteDirectory, html }) => {
      await writeFile(path.join(siteDirectory, "index.html"), html, "utf8");
    },
    delete: async ({ siteDirectory }) => {
      await rm(siteDirectory, { recursive: true, force: true });
    },
  });
