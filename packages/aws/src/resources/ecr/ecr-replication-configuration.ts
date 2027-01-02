// Checking level: untested
import { resource, ResourceNotFoundError } from "@notation/resource";
import * as v from "valibot";
import { change } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { oneAtATime } from "src/resources/utils/one-at-a-time";
import { optionalPackage } from "src/resources/utils/optional-package";
import { inConfigForm } from "src/resources/utils/same-form";
import { ecrClient } from "./client";
import { registryIdOf, registrySettingTaken } from "./registry";

const values = (
  await optionalPackage(
    "ecr",
    () => import("@notation/blueprints-aws-ecr/replication-configuration"),
  )
).values;

const rulesValue = v.pipe(
  v.array(
    v.strictObject({
      /** The registries that get a copy of each image. */
      destinations: v.pipe(
        v.array(
          v.strictObject({
            /** Such as `eu-west-1`. */
            region: v.string(),
            /** The ID of the account that has the registry. */
            registryId: v.string(),
          }),
        ),
        v.minLength(1),
        v.maxLength(25),
      ),
      /** The repositories to copy. Without it, ECR copies all of them. */
      repositoryFilters: v.optional(
        v.pipe(
          v.array(
            v.strictObject({
              /** The start of the name of a repository. */
              filter: v.string(),
              filterType: v.picklist(
                values["rules[].repositoryFilters[].filterType"],
              ),
            }),
          ),
          v.minLength(1),
          v.maxLength(100),
        ),
      ),
      /** Whether ECR also deletes an image or a tag at the destinations. */
      deleteReplication: v.optional(v.strictObject({ enabled: v.boolean() })),
    }),
  ),
  v.minLength(1),
  v.maxLength(25),
);

type Settings = { Rules: v.InferOutput<typeof rulesValue> };

export type ECRReplicationConfigurationSchema = {
  Key: { RegistryId: string };
  CreateParams: Settings;
  UpdateParams: Settings;
  ReadResult: {};
};

const ecrReplicationConfiguration = resource<ECRReplicationConfigurationSchema>(
  {
    type: "aws/ecr/ECRReplicationConfiguration",
    provider: "@notation/aws/resources/ecr",
    deletes: false,
    untested: true,
  },
);

const createInTurn = oneAtATime();

/**
 * Untested. Replacement is disabled. The rules by which the private ECR
 * registry of an account in a Region copies new images to other registries. A
 * registry has one list of rules. Create fails if the list has a rule. Delete
 * empties it, and keeps the copies. If someone else adds a rule between the
 * read and the create, deploy overwrites it.
 *
 * Follows the blueprint `aws/ecr/replication-configuration` at version 1.0.0.
 */
export const ECRReplicationConfiguration = ecrReplicationConfiguration
  .defineSchema({
    /** The ID of the registry, which is the ID of the account. */
    RegistryId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /**
     * All rules of the registry.
     *
     * Constraint: 1 to 25 entries
     */
    Rules: {
      propertyType: "param",
      presence: "required",
      value: rulesValue,
    },
  } as const)
  .defineOperations({
    create: (params) =>
      createInTurn(async () => {
        const { RegistryId, Rules } = await readReplication();
        if (Rules.length > 0) {
          throw registrySettingTaken(
            "replication rules",
            "delete the rules in ECR",
          );
        }
        try {
          await putRules(params.Rules);
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
        return { RegistryId };
      }),

    read: async (key, _context, params) => {
      const { Rules } = await readReplication();
      if (Rules.length === 0) {
        throw new ResourceNotFoundError("The ECR registry has no rules");
      }
      return { ...key, Rules: inConfigForm(params?.Rules, Rules) ?? Rules };
    },

    update: async (_key, _patch, params) => {
      await change(() => putRules(params.Rules));
    },

    delete: async () => {
      const { Rules } = await readReplication();
      if (Rules.length > 0) await change(() => putRules([]));
    },
  });

export type ECRReplicationConfigurationInstance = InstanceType<
  typeof ECRReplicationConfiguration
>;

async function readReplication(): Promise<Settings & { RegistryId: string }> {
  const output = await change(() => ecrClient().describeRegistry({}));
  // Without this, an answer that lacks the rules would count as no rules.
  if (!output.replicationConfiguration) {
    throw new Error("ECR returned no replication configuration");
  }
  return {
    RegistryId: registryIdOf(output),
    Rules: output.replicationConfiguration.rules ?? [],
  };
}

const putRules = (rules: Settings["Rules"]) =>
  ecrClient().putReplicationConfiguration({
    replicationConfiguration: { rules },
  });
