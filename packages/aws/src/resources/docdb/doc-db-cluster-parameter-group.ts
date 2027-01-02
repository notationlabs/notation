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
import { docDBClient } from "./client";
import { docDBTags } from "./tags";

const KIND = "DB cluster parameter group";

export type DocDBClusterParameterGroupKey = {
  DBClusterParameterGroupName: string;
};

export type DocDBClusterParameterGroupUpdateParams = {
  Parameters?: GroupParameter[];
  Tags?: Tags;
};

export type DocDBClusterParameterGroupCreateParams =
  DocDBClusterParameterGroupKey &
    DocDBClusterParameterGroupUpdateParams & {
      DBParameterGroupFamily: string;
      Description: string;
    };

export type DocDBClusterParameterGroupSchema = {
  Key: DocDBClusterParameterGroupKey;
  CreateParams: DocDBClusterParameterGroupCreateParams;
  UpdateParams: DocDBClusterParameterGroupUpdateParams;
  ReadResult: { DBClusterParameterGroupArn: string };
};

const docDBClusterParameterGroup = resource<DocDBClusterParameterGroupSchema>({
  type: "aws/docdb/DocDBClusterParameterGroup",
  provider: "@notation/aws/resources/docdb",
  deletes: false,
  requireCreateResult: true,
  untested: true,
});

const docDBClusterParameterGroupSchema =
  docDBClusterParameterGroup.defineSchema({
    /** The name, in lowercase. */
    DBClusterParameterGroupName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: groupName,
      rejectReplace: fixedGroup(KIND, "DBClusterParameterGroupName"),
    },
    /** The engine and its version, such as `docdb5.0`. */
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
 * Untested. Replacement is disabled. The settings of DocumentDB for whole
 * clusters. A change reaches every cluster that uses the group. Deploy never
 * reboots an instance, so a static parameter waits until you do.
 *
 * Create fails when a group has the name, and deploy doesn't take it over. AWS
 * refuses to delete a group that a database uses.
 *
 * Follows the blueprint `aws/docdb/db-cluster-parameter-group` at version 1.0.0.
 */
export const DocDBClusterParameterGroup =
  docDBClusterParameterGroupSchema.defineOperations({
    create: async (params, context) =>
      createParameterGroup(
        api,
        params.DBClusterParameterGroupName,
        () =>
          docDBClient().createDBClusterParameterGroup({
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

export type DocDBClusterParameterGroupInstance = InstanceType<
  typeof DocDBClusterParameterGroup
>;

const api: ParameterGroupApi = {
  kind: KIND,
  user: "DB cluster",
  tags: docDBTags,
  find: async (DBClusterParameterGroupName) => {
    const { DBClusterParameterGroups } =
      await docDBClient().describeDBClusterParameterGroups({
        DBClusterParameterGroupName,
      });
    const found = DBClusterParameterGroups.find(
      (group) =>
        group.DBClusterParameterGroupName === DBClusterParameterGroupName,
    );
    return found && { ARN: found.DBClusterParameterGroupArn };
  },
  parameters: (DBClusterParameterGroupName, Marker) =>
    docDBClient().describeDBClusterParameters({
      DBClusterParameterGroupName,
      Marker,
    }),
  modify: (DBClusterParameterGroupName, Parameters) =>
    docDBClient().modifyDBClusterParameterGroup({
      DBClusterParameterGroupName,
      Parameters,
    }),
  reset: (DBClusterParameterGroupName, Parameters) =>
    docDBClient().resetDBClusterParameterGroup({
      DBClusterParameterGroupName,
      Parameters,
    }),
  delete: (DBClusterParameterGroupName) =>
    docDBClient().deleteDBClusterParameterGroup({
      DBClusterParameterGroupName,
    }),
};
