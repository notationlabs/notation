// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeUserGroupsOutput } from "@notation/blueprints-aws-elasticache";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { observedSettings } from "src/resources/utils/settings";
import { tagList, tagTarget, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { elastiCacheClient } from "./client";
import {
  cacheName,
  checkAccessSettled,
  deleteAccess,
  lowercaseName,
  readTags,
  sendChange,
  writeTags,
} from "./shared";

export type ElastiCacheUserGroupKey = { UserGroupId: string };

export type ElastiCacheUserGroupUpdateParams = {
  Engine: "valkey" | "redis";
  UserIds: string[];
  Tags?: Tags;
};

export type ElastiCacheUserGroupSchema = {
  Key: ElastiCacheUserGroupKey;
  CreateParams: ElastiCacheUserGroupKey & ElastiCacheUserGroupUpdateParams;
  UpdateParams: ElastiCacheUserGroupUpdateParams;
  ReadResult: { ARN: string };
};

const elastiCacheUserGroup = resource<ElastiCacheUserGroupSchema>({
  type: "aws/elasticache/ElastiCacheUserGroup",
  provider: "@notation/aws/resources/elasticache",
  // Deploy only deletes a group that no cache uses.
  deletes: false,
  requireCreateResult: true,
  untested: true,
});

const elastiCacheUserGroupSchema = elastiCacheUserGroup.defineSchema({
  UserGroupId: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: cacheName(40),
  },
  Engine: {
    propertyType: "param",
    presence: "required",
    value: v.picklist(["valkey", "redis"]),
  },
  /** The IDs of all users of the group. Deploy removes every other user. */
  UserIds: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.array(v.pipe(lowercaseName, v.minLength(1))),
      v.minLength(1),
      v.check(
        (ids) => new Set(ids).size === ids.length,
        "Expected each user at most once",
      ),
    ),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
    default: {},
  },
  ARN: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. The users that can sign in to a cache.
 * Create fails when a group has the ID, and deploy doesn't take it over.
 * Deploy never deletes a group that a cache uses.
 *
 * Follows the blueprint `aws/elasticache/user-group` at version 1.0.0.
 */
export const ElastiCacheUserGroup = elastiCacheUserGroupSchema.defineOperations(
  {
    create: async (params) => {
      const { UserGroupId, Engine, UserIds, Tags } = params;
      if (await findGroup(UserGroupId)) {
        throw new Error(
          `Refusing to take over an existing ElastiCache user group with the ID ${UserGroupId}. Choose another ID.`,
        );
      }
      const elastiCache = elastiCacheClient();
      try {
        await elastiCache.createUserGroup({
          UserGroupId,
          Engine,
          UserIds,
          Tags: tagList(Tags, "Key", "Value"),
        });
      } catch (error) {
        const known = matchError(error, elastiCache.createUserGroup);
        // Deploy takes over a resource that is reported as existing.
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async ({ UserGroupId }, context, params) => {
      const live = await readGroup(UserGroupId);
      checkAccessSettled(nameOf(UserGroupId), live.Status, context);
      const UserIds = live.UserIds ?? [];
      return {
        UserGroupId,
        Engine: live.Engine,
        UserIds,
        // The order of the users has no meaning.
        ...observedSettings<{ UserIds?: string[] }>(
          ["UserIds"],
          { UserIds },
          params,
        ),
        ARN: live.ARN,
        Tags: await readTags(tagTarget(live.ARN, "ARN")),
      };
    },

    update: async ({ UserGroupId }, patch, params, _state, context) =>
      keepContext(context, async () => {
        const group = nameOf(UserGroupId);
        const live = await readGroup(UserGroupId);
        checkAccessSettled(group, live.Status, context);
        if (!context?.modified) {
          const current = live.UserIds ?? [];
          const wanted = "UserIds" in patch ? params.UserIds : current;
          const added = wanted.filter((id) => !current.includes(id));
          const removed = current.filter((id) => !wanted.includes(id));
          // One request makes both changes, because a Redis OSS group needs a
          // default user at all times.
          const request = {
            ...("Engine" in patch &&
              params.Engine !== live.Engine && { Engine: params.Engine }),
            ...(added.length > 0 && { UserIdsToAdd: added }),
            ...(removed.length > 0 && { UserIdsToRemove: removed }),
          };
          if (Object.keys(request).length > 0) {
            await sendChange(group, context, () =>
              elastiCacheClient().modifyUserGroup({ UserGroupId, ...request }),
            );
            throw waiting(`ElastiCache to update ${group}`, context, {
              modified: true,
            });
          }
        }
        if ("Tags" in patch) await writeTags(live.ARN, params.Tags);
      }),

    delete: async ({ UserGroupId }, _state, context) =>
      deleteAccess(nameOf(UserGroupId), context, {
        missing: "UserGroupNotFoundFault",
        readStatus: async () => {
          const live = await findGroup(UserGroupId);
          const caches = [
            ...(live?.ReplicationGroups ?? []),
            ...(live?.ServerlessCaches ?? []),
          ];
          if (!live || live.Status === "deleting" || caches.length === 0) {
            return live?.Status;
          }
          // The list can still name a cache that was deleted a moment ago.
          const attached = Number(context?.attached ?? 0);
          if (attached < STALE_LISTS) {
            throw waiting(
              `the caches ${caches.join(", ")} to leave ${nameOf(UserGroupId)}`,
              context,
              { attached: attached + 1 },
            );
          }
          throw new ResourceDeletionRefusedError(
            `The caches ${caches.join(", ")} use ${nameOf(UserGroupId)}. Give them another group or delete them, then try again.`,
          );
        },
        remove: () => elastiCacheClient().deleteUserGroup({ UserGroupId }),
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this ElastiCacheUserGroup would cut off the clients of its caches.";
      }
      return previous.Engine === "valkey" && desired?.Engine === "redis"
        ? "It isn't known whether ElastiCache can change a user group from valkey back to redis. Set Engine to valkey, or declare another group with its own ID and UserGroupId."
        : undefined;
    },
  },
);

export type ElastiCacheUserGroupInstance = InstanceType<
  typeof ElastiCacheUserGroup
>;

type LiveGroup = DescribeUserGroupsOutput["UserGroups"][number];

/** How often a group can still name a cache that no longer uses it. */
const STALE_LISTS = 5;

const nameOf = (UserGroupId: string) => `the user group ${UserGroupId}`;

async function findGroup(UserGroupId: string): Promise<LiveGroup | undefined> {
  const elastiCache = elastiCacheClient();
  try {
    return await findEntry(
      async (Marker) => {
        const page = await elastiCache.describeUserGroups({
          UserGroupId,
          Marker,
        });
        return { entries: page.UserGroups, next: page.Marker };
      },
      (entry) => [entry.UserGroupId],
      [UserGroupId],
    );
  } catch (error) {
    const known = matchError(error, elastiCache.describeUserGroups);
    // A missing service-linked role is also of the kind "not found".
    if (known?.code === "UserGroupNotFoundFault") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function readGroup(UserGroupId: string): Promise<LiveGroup> {
  const live = await findGroup(UserGroupId);
  if (!live) {
    throw new ResourceNotFoundError("ElastiCacheUserGroup was not found");
  }
  return live;
}
