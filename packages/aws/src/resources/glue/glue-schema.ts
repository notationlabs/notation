// Checking level: untested
import * as v from "valibot";
import { isUnknownAfterApply, resource } from "@notation/resource";
import type { GetSchemaOutput } from "@notation/blueprints-aws-glue";
import { change, readOrMissing } from "src/resources/utils/calls";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagMap, tagTarget, type Tags } from "src/resources/utils/tags";
import { checkState } from "src/resources/utils/wait";
import { glueClient } from "./client";
import { GlueRegistry } from "./glue-registry";
import {
  createNew,
  deleteAndWait,
  observed,
  readTags,
  registryDescription,
  registryName,
  setTags,
} from "./shared";

const values = (
  await optionalPackage(
    "glue",
    () => import("@notation/blueprints-aws-glue/schema"),
  )
).values;

export type GlueSchemaKey = { RegistryName: string; SchemaName: string };

export type GlueSchemaUpdateParams = {
  Compatibility: (typeof values)["Compatibility"][number];
  Description?: string;
  Tags?: Tags;
};

export type GlueSchemaCreateParams = GlueSchemaKey &
  GlueSchemaUpdateParams & {
    DataFormat: (typeof values)["DataFormat"][number];
    SchemaDefinition: string;
  };

export type GlueSchemaSchema = {
  Key: GlueSchemaKey;
  CreateParams: GlueSchemaCreateParams;
  UpdateParams: GlueSchemaUpdateParams;
  ReadResult: { SchemaArn: string };
};

const glueSchema = resource<GlueSchemaSchema>({
  type: "aws/glue/GlueSchema",
  provider: "@notation/aws/resources/glue",
  deletes: "every version of the schema",
  requireCreateResult: true,
  untested: true,
  // DeleteRegistry also deletes the schemas in the registry.
  blocksDeleteOf: [GlueRegistry.type],
});

const ANOTHER =
  "Declare another schema with its own ID and name, and move your applications to it.";

const glueSchemaSchema = glueSchema.defineSchema({
  /** The registry that has the schema. */
  RegistryName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: registryName,
    rejectReplace: () =>
      `A schema can't move to another registry without its versions. ${ANOTHER}`,
  },
  SchemaName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: registryName,
  },
  DataFormat: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(values.DataFormat),
    rejectReplace: () => `Glue can't change the DataFormat. ${ANOTHER}`,
  },
  /** Which new versions Glue accepts, compared with the ones before. */
  Compatibility: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(values.Compatibility),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: registryDescription,
  },
  /** The first version. Deploy doesn't register later ones. */
  SchemaDefinition: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.string(), v.regex(/\S/), v.maxLength(170_000)),
    rejectReplace: () =>
      "SchemaDefinition is the first version of the schema, and a replacement would lose the versions after it. Set it back, and register the new definition as a new version, with RegisterSchemaVersion or from your application.",
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  SchemaArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

const readSchema = ({
  RegistryName,
  SchemaName,
}: GlueSchemaKey): Promise<GetSchemaOutput> =>
  readOrMissing("GlueSchema", () =>
    glueClient().getSchema({ SchemaId: { RegistryName, SchemaName } }),
  );

const nameOf = ({ RegistryName, SchemaName }: GlueSchemaKey) =>
  `the schema ${SchemaName} of the registry ${RegistryName}`;

const SETTINGS = ["Compatibility", "Description"] as const;

/**
 * Untested. Replacement is disabled. A schema in the Glue Schema Registry, with
 * its first version. Producers and deploys of applications register the later
 * versions. Create fails when the registry has a schema with the name, and
 * deploy doesn't take it over. Delete removes every version, and succeeds when
 * the schema is already gone.
 *
 * Follows the blueprint `aws/glue/schema` at version 1.0.0.
 */
export const GlueSchema = glueSchemaSchema.defineOperations({
  create: async (params) => {
    const { RegistryName, SchemaName } = params;
    let created;
    await createNew(
      nameOf(params),
      () => readSchema(params),
      async () => {
        created = await glueClient().createSchema({
          RegistryId: { RegistryName },
          SchemaName,
          DataFormat: params.DataFormat,
          Compatibility: params.Compatibility,
          Description: params.Description,
          SchemaDefinition: params.SchemaDefinition,
          Tags: tagMap(params.Tags),
        });
      },
    );
    const { SchemaVersionStatus } = (created ?? {}) as {
      SchemaVersionStatus?: string;
    };
    if (SchemaVersionStatus === "FAILURE") {
      throw new Error(
        `Glue created ${nameOf(params)}, but couldn't register SchemaDefinition as its first version. Correct SchemaDefinition, delete the schema in Glue, then deploy again.`,
      );
    }
  },

  // DataFormat and SchemaDefinition are left out, because they can't change.
  read: async (key, context, params) => {
    const live = await readSchema(key);
    checkState(
      nameOf(key),
      live.SchemaStatus,
      { changing: ["PENDING", "DELETING"], failed: [] },
      context,
    );
    const SchemaArn = tagTarget(live.SchemaArn, "SchemaArn");
    return {
      RegistryName: key.RegistryName,
      SchemaName: key.SchemaName,
      ...observed<GlueSchemaUpdateParams>(SETTINGS, live, params),
      SchemaArn,
      Tags: await readTags(SchemaArn),
    };
  },

  update: async (key, patch, params) => {
    const { RegistryName, SchemaName } = key;
    const live = await readSchema(key);
    // Glue refuses to set the Compatibility that the schema already has.
    const changed = SETTINGS.filter(
      (name) => name in patch && params[name] && params[name] !== live[name],
    );
    if (changed.length > 0) {
      await change(() =>
        glueClient().updateSchema({
          SchemaId: { RegistryName, SchemaName },
          ...Object.fromEntries(changed.map((name) => [name, params[name]])),
          // A new Compatibility needs a checkpoint, which stays as it is.
          SchemaVersionNumber: { VersionNumber: live.SchemaCheckpoint },
        }),
      );
    }
    if ("Tags" in patch) {
      await setTags(tagTarget(live.SchemaArn, "SchemaArn"), params.Tags);
    }
  },

  delete: (key, _state, context) =>
    deleteAndWait(
      nameOf(key),
      context,
      async () => (await readSchema(key)).SchemaStatus,
      () =>
        glueClient().deleteSchema({
          SchemaId: {
            RegistryName: key.RegistryName,
            SchemaName: key.SchemaName,
          },
        }),
    ),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return `Replacing this GlueSchema would delete every version of it. ${ANOTHER}`;
    }
    if (!desired || isUnknownAfterApply(desired)) return undefined;
    return previous.Description !== undefined &&
      desired.Description === undefined
      ? "Notation can't confirm that Glue removes the Description of a schema. Set it to another text instead."
      : undefined;
  },
});

export type GlueSchemaInstance = InstanceType<typeof GlueSchema>;
