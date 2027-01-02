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

const KIND = "DB parameter group";

export type NeptuneDBParameterGroupKey = {
  DBParameterGroupName: string;
};

export type NeptuneDBParameterGroupUpdateParams = {
  Parameters?: GroupParameter[];
  Tags?: Tags;
};

export type NeptuneDBParameterGroupCreateParams = NeptuneDBParameterGroupKey &
  NeptuneDBParameterGroupUpdateParams & {
    DBParameterGroupFamily: string;
    Description: string;
  };

export type NeptuneDBParameterGroupSchema = {
  Key: NeptuneDBParameterGroupKey;
  CreateParams: NeptuneDBParameterGroupCreateParams;
  UpdateParams: NeptuneDBParameterGroupUpdateParams;
  ReadResult: { DBParameterGroupArn: string };
};

const neptuneDBParameterGroup = resource<NeptuneDBParameterGroupSchema>({
  type: "aws/neptune/NeptuneDBParameterGroup",
  provider: "@notation/aws/resources/neptune",
  deletes: false,
  requireCreateResult: true,
  untested: true,
});

const neptuneDBParameterGroupSchema = neptuneDBParameterGroup.defineSchema({
  /** The name, in lowercase. */
  DBParameterGroupName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: groupName,
    rejectReplace: fixedGroup(KIND, "DBParameterGroupName"),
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
  DBParameterGroupArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. The settings of Neptune for instances.
 * A change reaches every instance that uses the group. All of these parameters
 * are static and deploy never reboots an instance, so they wait until you do.
 *
 * Create fails when a group has the name, and deploy doesn't take it over. AWS
 * refuses to delete a group that a database uses.
 *
 * Follows the blueprint `aws/neptune/db-parameter-group` at version 1.0.0.
 */
export const NeptuneDBParameterGroup =
  neptuneDBParameterGroupSchema.defineOperations({
    create: async (params, context) =>
      createParameterGroup(
        api,
        params.DBParameterGroupName,
        () =>
          neptuneClient().createDBParameterGroup({
            DBParameterGroupName: params.DBParameterGroupName,
            DBParameterGroupFamily: params.DBParameterGroupFamily,
            Description: params.Description,
            Tags: tagList(params.Tags, "Key", "Value"),
          }),
        params.Parameters ?? [],
        context,
      ),

    // The family and the description are left out, because a difference in them
    // would ask for another group.
    read: async ({ DBParameterGroupName }, _context, params) => {
      const { ARN, ...group } = await readParameterGroup(
        api,
        DBParameterGroupName,
        params?.Parameters,
      );
      return { DBParameterGroupName, DBParameterGroupArn: ARN, ...group };
    },

    update: async ({ DBParameterGroupName }, patch, params, state, context) =>
      updateParameterGroup(
        api,
        DBParameterGroupName,
        patch,
        params,
        state,
        context,
      ),

    delete: async ({ DBParameterGroupName }) =>
      deleteParameterGroup(api, DBParameterGroupName),
  });

export type NeptuneDBParameterGroupInstance = InstanceType<
  typeof NeptuneDBParameterGroup
>;

const api: ParameterGroupApi = {
  kind: KIND,
  user: "DB instance",
  tags: neptuneTags,
  find: async (DBParameterGroupName) => {
    const { DBParameterGroups } =
      await neptuneClient().describeDBParameterGroups({ DBParameterGroupName });
    const found = DBParameterGroups.find(
      (group) => group.DBParameterGroupName === DBParameterGroupName,
    );
    return found && { ARN: found.DBParameterGroupArn };
  },
  parameters: (DBParameterGroupName, Marker) =>
    neptuneClient().describeDBParameters({ DBParameterGroupName, Marker }),
  modify: (DBParameterGroupName, Parameters) =>
    neptuneClient().modifyDBParameterGroup({
      DBParameterGroupName,
      Parameters,
    }),
  // Without ResetAllParameters, Neptune resets the whole group.
  reset: (DBParameterGroupName, Parameters) =>
    neptuneClient().resetDBParameterGroup({
      DBParameterGroupName,
      ResetAllParameters: false,
      Parameters,
    }),
  delete: (DBParameterGroupName) =>
    neptuneClient().deleteDBParameterGroup({ DBParameterGroupName }),
};
