// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import type { ListSourceApiAssociationsOutput } from "@notation/blueprints-aws-appsync";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
  removedParam,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { checkCreated, createdKey } from "src/resources/utils/finish-create";
import { finishLongCreate } from "src/resources/utils/finish-long-create";
import { keepContext, waiting } from "src/resources/utils/wait";
import { appSyncClient } from "./client";
import { detailsOf, waitAtFirst, type Context } from "./shared";

const NAME = "AppSyncSourceApiAssociation";

const MERGE_TYPES = ["MANUAL_MERGE", "AUTO_MERGE"] as const;

const configValue = v.strictObject({
  /**
   * With `AUTO_MERGE`, AppSync merges each later change of the source API too.
   * With `MANUAL_MERGE`, someone has to start each later merge.
   */
  mergeType: v.picklist(MERGE_TYPES),
});

const DEFAULT: Config = { mergeType: "MANUAL_MERGE" };

type Config = v.InferOutput<typeof configValue>;

export type AppSyncSourceApiAssociationKey = {
  MergedApiIdentifier: string;
  AssociationId: string;
};

export type AppSyncSourceApiAssociationUpdateParams = {
  Description?: string;
  SourceApiAssociationConfig?: Config;
};

export type AppSyncSourceApiAssociationCreateParams = {
  MergedApiIdentifier: string;
  SourceApiIdentifier: string;
} & AppSyncSourceApiAssociationUpdateParams;

export type AppSyncSourceApiAssociationSchema = {
  Key: AppSyncSourceApiAssociationKey;
  CreateParams: AppSyncSourceApiAssociationCreateParams;
  UpdateParams: AppSyncSourceApiAssociationUpdateParams;
  ReadResult: { AssociationArn?: string };
};

const sourceApiAssociation = resource<AppSyncSourceApiAssociationSchema>({
  type: "aws/appsync/AppSyncSourceApiAssociation",
  provider: "@notation/aws/resources/appsync",
  deletes: false,
  untested: true,
});

/**
 * Untested. Replacement is disabled. Adds a source API to a merged API of the
 * account that you deploy to. Create waits for the first merge. It fails if the
 * merged API already has the source API, and deploy doesn't take that over.
 *
 * Follows the blueprint `aws/appsync/source-api-association` at version 1.0.0.
 */
export const AppSyncSourceApiAssociation = sourceApiAssociation
  .defineSchema({
    /** The ID of the merged API. */
    MergedApiIdentifier: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[A-Za-z0-9]+$/,
          "Expected the ID of a merged API in this account, not its ARN",
        ),
      ),
    },
    /** AppSync assigns it. */
    AssociationId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /** The ID of the source API, or its ARN if another account has it. */
    SourceApiIdentifier: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    Description: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.string(), v.minLength(1)),
    },
    SourceApiAssociationConfig: {
      propertyType: "param",
      presence: "optional",
      default: DEFAULT,
      value: configValue,
    },
    AssociationArn: {
      propertyType: "computed",
      presence: "optional",
      immutable: true,
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async (params, context) => {
      const { MergedApiIdentifier } = params;
      const AssociationId =
        createdKey(context) ?? (await createAssociation(params));
      const key = { MergedApiIdentifier, AssociationId };
      await finishLongCreate(NAME, AssociationId, context, async (current) => {
        waitAtFirst(`AppSync to merge ${nameOf(key)}`, current);
        await merged(key, current);
      });
      return { AssociationId };
    },

    // The source API is left out, because a difference in it would ask for
    // another association.
    read: async (key, context, params) => {
      checkCreated(NAME, key.AssociationId);
      const live = await readAssociation(key);
      if (isDeleting(live)) {
        throw waiting(`AppSync to delete ${nameOf(key)}`, context);
      }
      return {
        ...key,
        ...(params?.Description !== undefined && {
          Description: live.description || (null as unknown as undefined),
        }),
        // Without a value, deploy updates the association, which starts the
        // first merge again.
        SourceApiAssociationConfig: neverMerged(live)
          ? (null as unknown as undefined)
          : ((live.sourceApiAssociationConfig as Config | undefined) ??
            DEFAULT),
        AssociationArn: live.associationArn,
      };
    },

    update: (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        const ids = idsOf(key);
        const live = await readAssociation(key);
        if (isDeleting(live) || isMerging(live)) {
          throw waiting(`AppSync to merge ${nameOf(key)}`, context);
        }
        if (!context?.updated) {
          await change(() =>
            appSyncClient().updateSourceApiAssociation({
              ...ids,
              // AWS doesn't say whether an update without it clears it.
              description:
                params.Description ?? (live.description || undefined),
              sourceApiAssociationConfig:
                params.SourceApiAssociationConfig ?? DEFAULT,
            }),
          );
          // A change to AUTO_MERGE can start a merge.
          throw waiting(`AppSync to update ${nameOf(key)}`, context, {
            updated: true,
          });
        }
        if (!context.merging && neverMerged(live)) {
          await change(() => appSyncClient().startSchemaMerge(ids));
          throw waiting(`AppSync to merge ${nameOf(key)}`, context, {
            merging: true,
          });
        }
        if (context.merging || "SourceApiAssociationConfig" in patch) {
          checkMerge(key, live);
        }
      }),

    delete: (key, _state, context) =>
      keepContext(context, async () => {
        const live = await orMissing(readAssociation(key));
        if (!live) return;
        const deleting = { deleting: true };
        if (isDeleting(live)) {
          throw waiting(`AppSync to delete ${nameOf(key)}`, context, deleting);
        }
        if (context?.deleting) {
          if (live.sourceApiAssociationStatus === "DELETION_FAILED") {
            throw new Error(
              `AppSync couldn't delete ${nameOf(key)}${detailsOf(live.sourceApiAssociationStatusDetail)}`,
            );
          }
        } else {
          await remove(() =>
            appSyncClient().disassociateSourceGraphqlApi(idsOf(key)),
          );
        }
        throw waiting(`AppSync to delete ${nameOf(key)}`, context, deleting);
      }),

    rejectChange: (previous, desired) =>
      desired &&
      !isUnknownAfterApply(desired) &&
      removedParam(previous, desired, ["Description"])
        ? "AWS doesn't say how to remove the Description of an association. Set the text that you want instead."
        : undefined,
  });

export type AppSyncSourceApiAssociationInstance = InstanceType<
  typeof AppSyncSourceApiAssociation
>;

const idsOf = (key: AppSyncSourceApiAssociationKey) => ({
  mergedApiIdentifier: key.MergedApiIdentifier,
  associationId: key.AssociationId,
});

const nameOf = (key: AppSyncSourceApiAssociationKey) =>
  `the association ${key.AssociationId} of the merged API ${key.MergedApiIdentifier}`;

async function readAssociation(key: AppSyncSourceApiAssociationKey) {
  const { sourceApiAssociation: live } = await readOrMissing(NAME, () =>
    appSyncClient().getSourceApiAssociation(idsOf(key)),
  );
  if (!live) throw new ResourceNotFoundError(`${NAME} was not found`);
  return live;
}

type Live = Awaited<ReturnType<typeof readAssociation>>;

const hasStatus =
  (...states: string[]) =>
  (live: Live) =>
    states.includes(live.sourceApiAssociationStatus ?? "");

const isMerging = hasStatus("MERGE_SCHEDULED", "MERGE_IN_PROGRESS");
const isDeleting = hasStatus("DELETION_SCHEDULED", "DELETION_IN_PROGRESS");
const hasFailed = hasStatus("MERGE_FAILED", "AUTO_MERGE_SCHEDULE_FAILED");

/**
 * Whether the first merge failed, so the merged API has nothing of the source
 * API. Deploy finishes that merge. A later one is left to AppSync and to the
 * person who started it.
 */
const neverMerged = (live: Live) =>
  hasFailed(live) && !live.lastSuccessfulMergeDate;

function checkMerge(key: AppSyncSourceApiAssociationKey, live: Live): void {
  if (!hasFailed(live)) return;
  throw new Error(
    `AppSync couldn't merge the source API of ${nameOf(key)}${detailsOf(live.sourceApiAssociationStatusDetail)}`,
  );
}

/** Waits for a merge, and throws if it has failed. */
async function merged(
  key: AppSyncSourceApiAssociationKey,
  context: Context,
): Promise<void> {
  const live = await readAssociation(key);
  if (isMerging(live)) {
    throw waiting(`AppSync to merge ${nameOf(key)}`, context);
  }
  checkMerge(key, live);
}

async function createAssociation(
  params: AppSyncSourceApiAssociationCreateParams,
): Promise<string> {
  const { MergedApiIdentifier, SourceApiIdentifier } = params;
  // AWS doesn't say whether a second create returns the same association.
  const existing = await findSource(MergedApiIdentifier, SourceApiIdentifier);
  if (existing) {
    throw new Error(
      `The merged API ${MergedApiIdentifier} already has the source API ${SourceApiIdentifier}, and Notation can't confirm that this deployment added it. If you changed the ID of the resource in your code, change it back. If an earlier deploy was interrupted, it may have made the association ${existing.associationId}. Delete it in AppSync and deploy again only if it is yours.`,
    );
  }
  let output;
  try {
    output = await appSyncClient().associateSourceGraphqlApi({
      mergedApiIdentifier: MergedApiIdentifier,
      sourceApiIdentifier: SourceApiIdentifier,
      description: params.Description,
      sourceApiAssociationConfig: params.SourceApiAssociationConfig ?? DEFAULT,
    });
  } catch (error) {
    throw mapToStandardCreateError(error);
  }
  const id = output.sourceApiAssociation?.associationId;
  if (!id) {
    throw new Error(
      `AppSync returned no ID for the new association of the merged API ${MergedApiIdentifier}. Check the API before you deploy again.`,
    );
  }
  return id;
}

async function findSource(apiId: string, source: string) {
  const id = source.split("/").at(-1);
  const tokens = new Set<string>();
  let nextToken: string | undefined;
  do {
    const page: ListSourceApiAssociationsOutput = await change(() =>
      appSyncClient().listSourceApiAssociations({ apiId, nextToken }),
    );
    const found = page.sourceApiAssociationSummaries?.find(
      (entry) => entry.sourceApiArn === source || entry.sourceApiId === id,
    );
    if (found) return found;
    nextToken = page.nextToken || undefined;
    if (nextToken && tokens.has(nextToken)) {
      throw new Error("AppSync returned the same page of associations again");
    }
    if (nextToken) tokens.add(nextToken);
  } while (nextToken);
  return undefined;
}
