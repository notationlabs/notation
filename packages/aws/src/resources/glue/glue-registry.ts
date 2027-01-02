// Checking level: untested
import * as v from "valibot";
import { isUnknownAfterApply, resource } from "@notation/resource";
import type { GetRegistryOutput } from "@notation/blueprints-aws-glue";
import { change, readOrMissing } from "src/resources/utils/calls";
import { tagMap, tagTarget, type Tags } from "src/resources/utils/tags";
import { checkState } from "src/resources/utils/wait";
import { glueClient } from "./client";
import {
  createNew,
  deleteAndWait,
  observed,
  readTags,
  registryDescription,
  registryName,
  setTags,
} from "./shared";

export type GlueRegistryUpdateParams = { Description?: string; Tags?: Tags };

export type GlueRegistrySchema = {
  Key: { RegistryName: string };
  CreateParams: { RegistryName: string } & GlueRegistryUpdateParams;
  UpdateParams: GlueRegistryUpdateParams;
  ReadResult: { RegistryArn: string };
};

const glueRegistry = resource<GlueRegistrySchema>({
  type: "aws/glue/GlueRegistry",
  provider: "@notation/aws/resources/glue",
  deletes: "every schema in the registry, with its versions",
  requireCreateResult: true,
  untested: true,
});

const glueRegistrySchema = glueRegistry.defineSchema({
  RegistryName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: registryName,
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: registryDescription,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  RegistryArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

const readRegistry = (RegistryName: string): Promise<GetRegistryOutput> =>
  readOrMissing("GlueRegistry", () =>
    glueClient().getRegistry({ RegistryId: { RegistryName } }),
  );

/**
 * Untested. Replacement is disabled. A named collection of schemas in the Glue
 * Schema Registry. Create fails when a registry has the name, and deploy
 * doesn't take it over. Delete also deletes every schema in the registry, and
 * succeeds when the registry is already gone.
 *
 * Follows the blueprint `aws/glue/registry` at version 1.0.0.
 */
export const GlueRegistry = glueRegistrySchema.defineOperations({
  create: ({ RegistryName, Description, Tags }) =>
    createNew(
      `a registry named ${RegistryName}`,
      () => readRegistry(RegistryName),
      () =>
        glueClient().createRegistry({
          RegistryName,
          Description,
          Tags: tagMap(Tags),
        }),
    ),

  read: async ({ RegistryName }, context, params) => {
    const live = await readRegistry(RegistryName);
    checkState(
      `the registry ${RegistryName}`,
      live.Status,
      { changing: ["DELETING"], failed: [] },
      context,
    );
    const RegistryArn = tagTarget(live.RegistryArn, "RegistryArn");
    return {
      RegistryName,
      ...observed<GlueRegistryUpdateParams>(["Description"], live, params),
      RegistryArn,
      Tags: await readTags(RegistryArn),
    };
  },

  update: async ({ RegistryName }, patch, { Description, Tags }) => {
    if ("Description" in patch && Description) {
      await change(() =>
        glueClient().updateRegistry({
          RegistryId: { RegistryName },
          Description,
        }),
      );
    }
    if ("Tags" in patch) {
      const { RegistryArn } = await readRegistry(RegistryName);
      await setTags(tagTarget(RegistryArn, "RegistryArn"), Tags);
    }
  },

  delete: ({ RegistryName }, _state, context) =>
    deleteAndWait(
      `the registry ${RegistryName}`,
      context,
      async () => (await readRegistry(RegistryName)).Status,
      () => glueClient().deleteRegistry({ RegistryId: { RegistryName } }),
    ),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this GlueRegistry would delete every schema in it. Declare another registry with its own ID and name.";
    }
    if (!desired || isUnknownAfterApply(desired)) return undefined;
    return previous.Description !== undefined &&
      desired.Description === undefined
      ? "Glue can't remove the Description of a registry. Set it to another text instead."
      : undefined;
  },
});

export type GlueRegistryInstance = InstanceType<typeof GlueRegistry>;
