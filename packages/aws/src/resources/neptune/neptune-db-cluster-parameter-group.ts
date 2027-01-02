// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { tagsValue } from "src/resources/tags";
import {
  createParameterGroup,
  deleteParameterGroup,
  fixedGroup,
  groupName,
  parametersValue,
  readParameterGroup,
  updateParameterGroup,
  type GroupParameter,
  type ParameterGroupApi,
} from "src/resources/utils/database/parameter-group";
import { tagList, type Tags } from "src/resources/utils/tags";
import { neptuneClient } from "./client";
import { neptuneTags } from "./tags";

const KIND = "DB cluster parameter group";

export type NeptuneDBClusterParameterGroupKey = {
  DBClusterParameterGroupName: string;
};

export type NeptuneDBClusterParameterGroupUpdateParams = {
  Parameters?: GroupParameter[];
  Tags?: Tags;
};

export type NeptuneDBClusterParameterGroupCreateParams =
  NeptuneDBClusterParameterGroupKey &
    NeptuneDBClusterParameterGroupUpdateParams & {
      DBParameterGroupFamily: string;
      Description: string;
    };

export type NeptuneDBClusterParameterGroupSchema = {
  Key: NeptuneDBClusterParameterGroupKey;
  CreateParams: NeptuneDBClusterParameterGroupCreateParams;
  UpdateParams: NeptuneDBClusterParameterGroupUpdateParams;
  ReadResult: { DBClusterParameterGroupArn: string };
};

const neptuneDBClusterParameterGroup =
  resource<NeptuneDBClusterParameterGroupSchema>({
    type: "aws/neptune/NeptuneDBClusterParameterGroup",
    provider: "@notation/aws/resources/neptune",
    deletes: false,
    requireCreateResult: true,
    untested: true,
  });

const neptuneDBClusterParameterGroupSchema =
  neptuneDBClusterParameterGroup.defineSchema({
    /** The name, in lowercase. */
    DBClusterParameterGroupName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: groupName,
      rejectReplace: fixedGroup(KIND, "DBClusterParameterGroupName"),
    },
    /** The engine and its version, such as `neptune1.4`. */
    DBParameterGroupFamily: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
      rejectReplace: fixedGroup(KIND, "DBParameterGroupFamily"),
    },
    Description: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
      rejectReplace: fixedGroup(KIND, "Description"),
    },
    /**
     * The settings that differ from the defaults of the engine. Deploy resets
     * every other parameter that someone has set in the group. The values are
     * visible in the state and in plans, so they must not hold a secret.
     *
     * Without `ApplyMethod`, deploy applies a dynamic parameter at once, and a
     * static one when the instances are rebooted.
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
 * Untested. Replacement is disabled. The settings of Neptune for whole
 * clusters. A change reaches every cluster that uses the group. Deploy never
 * reboots an instance, so a static parameter waits until you do.
 *
 * Create fails when a group has the name, and deploy doesn't take it over. AWS
 * refuses to delete a group that a database uses.
 *
 * Follows the blueprint `aws/neptune/db-cluster-parameter-group` at version 1.0.0.
 */
export const NeptuneDBClusterParameterGroup =
  neptuneDBClusterParameterGroupSchema.defineOperations({
    create: async (params, context) =>
      createParameterGroup(
        api,
        params.DBClusterParameterGroupName,
        () =>
          neptuneClient().createDBClusterParameterGroup({
            DBClusterParameterGroupName: params.DBClusterParameterGroupName,
            DBParameterGroupFamily: params.DBParameterGroupFamily,
            Description: params.Description,
            Tags: tagList(params.Tags, "Key", "Value"),
          }),
        params.Parameters ?? [],
        context,
      ),

    // The family and the description are left out, because a difference in them
    // would ask for another group.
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
  });

export type NeptuneDBClusterParameterGroupInstance = InstanceType<
  typeof NeptuneDBClusterParameterGroup
>;

const api: ParameterGroupApi = {
  kind: KIND,
  user: "DB cluster",
  tags: neptuneTags,
  find: async (DBClusterParameterGroupName) => {
    const { DBClusterParameterGroups } =
      await neptuneClient().describeDBClusterParameterGroups({
        DBClusterParameterGroupName,
      });
    const found = DBClusterParameterGroups.find(
      (group) =>
        group.DBClusterParameterGroupName === DBClusterParameterGroupName,
    );
    return found && { ARN: found.DBClusterParameterGroupArn };
  },
  parameters: (DBClusterParameterGroupName, Marker) =>
    neptuneClient().describeDBClusterParameters({
      DBClusterParameterGroupName,
      Marker,
    }),
  modify: (DBClusterParameterGroupName, Parameters) =>
    neptuneClient().modifyDBClusterParameterGroup({
      DBClusterParameterGroupName,
      Parameters,
    }),
  reset: (DBClusterParameterGroupName, Parameters) =>
    neptuneClient().resetDBClusterParameterGroup({
      DBClusterParameterGroupName,
      Parameters,
    }),
  delete: (DBClusterParameterGroupName) =>
    neptuneClient().deleteDBClusterParameterGroup({
      DBClusterParameterGroupName,
    }),
};
