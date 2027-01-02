// Checking level: standard
import * as v from "valibot";
import { resource } from "@notation/resource";
import { tagsValue } from "src/resources/tags";
import { tagList, type Tags } from "src/resources/utils/tags";
import { rdsClient } from "./client";
import { rejectGroupChange } from "./group";
import { rdsTags } from "./tags";
import {
  createParameterGroup,
  deleteParameterGroup,
  groupName,
  parametersValue,
  readParameterGroup,
  updateParameterGroup,
  type GroupParameter,
  type ParameterGroupApi,
} from "src/resources/utils/database/parameter-group";

export type RDSDBClusterParameterGroupKey = {
  DBClusterParameterGroupName: string;
};

export type RDSDBClusterParameterGroupUpdateParams = {
  Parameters?: GroupParameter[];
  Tags?: Tags;
};

export type RDSDBClusterParameterGroupCreateParams =
  RDSDBClusterParameterGroupKey &
    RDSDBClusterParameterGroupUpdateParams & {
      DBParameterGroupFamily: string;
      Description: string;
    };

export type RDSDBClusterParameterGroupSchema = {
  Key: RDSDBClusterParameterGroupKey;
  CreateParams: RDSDBClusterParameterGroupCreateParams;
  UpdateParams: RDSDBClusterParameterGroupUpdateParams;
  ReadResult: { DBClusterParameterGroupArn: string };
};

const rdsDBClusterParameterGroup = resource<RDSDBClusterParameterGroupSchema>({
  type: "aws/rds/RDSDBClusterParameterGroup",
  provider: "@notation/aws/resources/rds",
  deletes: false,
  requireCreateResult: true,
  // rejectChange asks for a new name with every other change that replaces the
  // group, so both can exist.
  replaceCreatesFirst: true,
});

const rdsDBClusterParameterGroupSchema =
  rdsDBClusterParameterGroup.defineSchema({
    /** The name, in lowercase. */
    DBClusterParameterGroupName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: groupName,
    },
    /** The engine and its major version, such as `aurora-postgresql17`. */
    DBParameterGroupFamily: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    Description: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /**
     * The settings that differ from the defaults of the engine. Deploy resets
     * every other parameter that someone has set in the group. The values are
     * visible in the state and in plans, so they must not hold a secret.
     *
     * Without `ApplyMethod`, deploy applies a dynamic parameter at once, and a
     * static one when the database is rebooted.
     */
    Parameters: {
      propertyType: "param",
      presence: "optional",
      default: [],
      value: parametersValue,
    },
    Tags: {
      propertyType: "param",
      presence: "optional",
      default: {},
      value: tagsValue,
    },
    DBClusterParameterGroupArn: {
      propertyType: "computed",
      presence: "required",
      immutable: true,
      value: v.string(),
    },
  } as const);

/**
 * The settings of the engine for the instances of an Aurora or a Multi-AZ DB
 * cluster. A change reaches every cluster that uses the group. Deploy never
 * reboots an instance, so a static parameter waits until you do.
 *
 * Create fails when a group has the name, and deploy doesn't take it over. A
 * new name creates the new group before the old one is deleted, and RDS refuses
 * to delete a group that a cluster uses.
 *
 * Follows the blueprint `aws/rds/db-cluster-parameter-group` at version 1.0.0.
 */
export const RDSDBClusterParameterGroup =
  rdsDBClusterParameterGroupSchema.defineOperations({
    create: async (params, context) =>
      createParameterGroup(
        api,
        params.DBClusterParameterGroupName,
        () =>
          rdsClient().createDBClusterParameterGroup({
            DBClusterParameterGroupName: params.DBClusterParameterGroupName,
            DBParameterGroupFamily: params.DBParameterGroupFamily,
            Description: params.Description,
            Tags: tagList(params.Tags, "Key", "Value"),
          }),
        params.Parameters ?? [],
        context,
      ),

    // The family and the description are left out, because a difference in them
    // would replace the group.
    read: async ({ DBClusterParameterGroupName }, _context, params) => {
      const { ARN, ...group } = await readParameterGroup(
        api,
        DBClusterParameterGroupName,
        params?.Parameters,
      );
      return {
        DBClusterParameterGroupName,
        DBClusterParameterGroupArn: ARN,
        ...group,
      };
    },

    update: async (
      { DBClusterParameterGroupName },
      patch,
      params,
      state,
      context,
    ) =>
      updateParameterGroup(
        api,
        DBClusterParameterGroupName,
        patch,
        params,
        state,
        context,
      ),

    delete: async ({ DBClusterParameterGroupName }) =>
      deleteParameterGroup(api, DBClusterParameterGroupName),

    rejectChange: (previous, desired, context) =>
      rejectGroupChange(
        api.kind,
        "DBClusterParameterGroupName",
        ["DBParameterGroupFamily", "Description"],
        previous,
        desired,
        context,
      ),
  });

export type RDSDBClusterParameterGroupInstance = InstanceType<
  typeof RDSDBClusterParameterGroup
>;

const api: ParameterGroupApi = {
  kind: "DB cluster parameter group",
  user: "DB cluster",
  tags: rdsTags,
  find: async (DBClusterParameterGroupName) => {
    const { DBClusterParameterGroups } =
      await rdsClient().describeDBClusterParameterGroups({
        DBClusterParameterGroupName,
      });
    const found = DBClusterParameterGroups.find(
      (group) =>
        group.DBClusterParameterGroupName === DBClusterParameterGroupName,
    );
    return found && { ARN: found.DBClusterParameterGroupArn };
  },
  parameters: (DBClusterParameterGroupName, Marker) =>
    rdsClient().describeDBClusterParameters({
      DBClusterParameterGroupName,
      Marker,
    }),
  modify: (DBClusterParameterGroupName, Parameters) =>
    rdsClient().modifyDBClusterParameterGroup({
      DBClusterParameterGroupName,
      Parameters,
    }),
  reset: (DBClusterParameterGroupName, Parameters) =>
    rdsClient().resetDBClusterParameterGroup({
      DBClusterParameterGroupName,
      Parameters,
    }),
  delete: (DBClusterParameterGroupName) =>
    rdsClient().deleteDBClusterParameterGroup({ DBClusterParameterGroupName }),
};
