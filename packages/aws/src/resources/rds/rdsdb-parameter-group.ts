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

export type RDSDBParameterGroupKey = { DBParameterGroupName: string };

export type RDSDBParameterGroupUpdateParams = {
  Parameters?: GroupParameter[];
  Tags?: Tags;
};

export type RDSDBParameterGroupCreateParams = RDSDBParameterGroupKey &
  RDSDBParameterGroupUpdateParams & {
    DBParameterGroupFamily: string;
    Description: string;
  };

export type RDSDBParameterGroupSchema = {
  Key: RDSDBParameterGroupKey;
  CreateParams: RDSDBParameterGroupCreateParams;
  UpdateParams: RDSDBParameterGroupUpdateParams;
  ReadResult: { DBParameterGroupArn: string };
};

const rdsDBParameterGroup = resource<RDSDBParameterGroupSchema>({
  type: "aws/rds/RDSDBParameterGroup",
  provider: "@notation/aws/resources/rds",
  deletes: false,
  requireCreateResult: true,
  // rejectChange asks for a new name with every other change that replaces the
  // group, so both can exist.
  replaceCreatesFirst: true,
});

const rdsDBParameterGroupSchema = rdsDBParameterGroup.defineSchema({
  /** The name, in lowercase. */
  DBParameterGroupName: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: groupName,
  },
  /** The engine and its major version, such as `postgres17`. */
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
  DBParameterGroupArn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

/**
 * The settings of the engine for DB instances, also for those of an Aurora
 * cluster, where they override the cluster's own group. A change reaches every
 * instance that uses the group. Deploy never reboots an instance, so a static
 * parameter waits until you do.
 *
 * Create fails when a group has the name, and deploy doesn't take it over. A
 * new name creates the new group before the old one is deleted, and RDS refuses
 * to delete a group that an instance uses.
 *
 * Follows the blueprint `aws/rds/db-parameter-group` at version 1.0.0.
 */
export const RDSDBParameterGroup = rdsDBParameterGroupSchema.defineOperations({
  create: async (params, context) =>
    createParameterGroup(
      api,
      params.DBParameterGroupName,
      () =>
        rdsClient().createDBParameterGroup({
          DBParameterGroupName: params.DBParameterGroupName,
          DBParameterGroupFamily: params.DBParameterGroupFamily,
          Description: params.Description,
          Tags: tagList(params.Tags, "Key", "Value"),
        }),
      params.Parameters ?? [],
      context,
    ),

  // The family and the description are left out, because a difference in them
  // would replace the group.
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

  rejectChange: (previous, desired, context) =>
    rejectGroupChange(
      api.kind,
      "DBParameterGroupName",
      ["DBParameterGroupFamily", "Description"],
      previous,
      desired,
      context,
    ),
});

export type RDSDBParameterGroupInstance = InstanceType<
  typeof RDSDBParameterGroup
>;

const api: ParameterGroupApi = {
  kind: "DB parameter group",
  user: "DB instance",
  tags: rdsTags,
  find: async (DBParameterGroupName) => {
    const { DBParameterGroups } = await rdsClient().describeDBParameterGroups({
      DBParameterGroupName,
    });
    const found = DBParameterGroups.find(
      (group) => group.DBParameterGroupName === DBParameterGroupName,
    );
    return found && { ARN: found.DBParameterGroupArn };
  },
  parameters: (DBParameterGroupName, Marker) =>
    rdsClient().describeDBParameters({ DBParameterGroupName, Marker }),
  modify: (DBParameterGroupName, Parameters) =>
    rdsClient().modifyDBParameterGroup({ DBParameterGroupName, Parameters }),
  reset: (DBParameterGroupName, Parameters) =>
    rdsClient().resetDBParameterGroup({
      DBParameterGroupName,
      // Without it, RDS resets the whole group.
      ResetAllParameters: false,
      Parameters,
    }),
  delete: (DBParameterGroupName) =>
    rdsClient().deleteDBParameterGroup({ DBParameterGroupName }),
};
