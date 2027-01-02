// Checking level: untested
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  AssociatePackageInput,
  ListPackagesForDomainOutput,
} from "@notation/blueprints-aws-opensearch";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { findEntry } from "src/resources/utils/find-entry";
import { observedSettings } from "src/resources/utils/settings";
import { keepContext, waiting } from "src/resources/utils/wait";
import { amazonOpenSearchServiceClient } from "./client";
import {
  messageOf,
  removedMessage,
  removedSetting,
  STALE_READS,
  waitsSince,
  withLive,
  type Context,
} from "./shared";

const packageId = v.pipe(
  v.string(),
  v.regex(
    /^([FG][0-9]+|pkg-[a-f0-9]+)$/,
    "Expected the ID of a package, such as F123456789",
  ),
);

const associationConfiguration = v.strictObject({
  KeyStoreAccessOption: v.optional(
    v.strictObject({
      KeyStoreAccessEnabled: v.boolean(),
      KeyAccessRoleArn: v.optional(v.string()),
    }),
  ),
});

export type OpenSearchPackageAssociationKey = {
  DomainName: string;
  PackageID: string;
};

export type OpenSearchPackageAssociationUpdateParams = {
  PackageVersion?: string;
  PrerequisitePackageIDList?: string[];
  AssociationConfiguration?: v.InferOutput<typeof associationConfiguration>;
};

export type OpenSearchPackageAssociationSchema = {
  Key: OpenSearchPackageAssociationKey;
  CreateParams: OpenSearchPackageAssociationKey &
    OpenSearchPackageAssociationUpdateParams;
  UpdateParams: OpenSearchPackageAssociationUpdateParams;
  ReadResult: { ReferencePath?: string };
};

const openSearchPackageAssociation =
  resource<OpenSearchPackageAssociationSchema>({
    type: "aws/opensearch/OpenSearchPackageAssociation",
    provider: "@notation/aws/resources/opensearch",
    deletes: "package on the domain, which its indexes can need",
    // AssociatePackage changes an association that exists, whoever made it.
    requireCreateResult: true,
    untested: true,
  });

const openSearchPackageAssociationSchema =
  openSearchPackageAssociation.defineSchema({
    DomainName: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.string(),
    },
    PackageID: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: packageId,
    },
    /**
     * The version that the domain should have, such as `v2`. Import it into the
     * package first. AWS always deploys the newest version, so deploy fails if
     * this is another one. Without it, deploy ignores the version.
     */
    PackageVersion: {
      propertyType: "param",
      presence: "optional",
      value: v.string(),
    },
    /** The packages that the domain must have before this one. */
    PrerequisitePackageIDList: {
      propertyType: "param",
      presence: "optional",
      value: v.array(packageId),
    },
    /** The access to the key store that a package can need. */
    AssociationConfiguration: {
      propertyType: "param",
      presence: "optional",
      value: associationConfiguration,
    },
    /** The path of the package on the nodes, for the settings of an index. */
    ReferencePath: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const);

const SETTINGS = [
  "PackageVersion",
  "PrerequisitePackageIDList",
  "AssociationConfiguration",
] as const;

/**
 * Untested. Replacement is disabled. Puts a package, such as a dictionary or a
 * plugin, on an OpenSearch Service domain. Create fails when the domain has the
 * package. AWS has no call that refuses it, so deploy takes over an association
 * that someone else makes between the read and the create.
 *
 * Follows the blueprint `aws/opensearch/package-association` at version 1.0.0.
 */
export const OpenSearchPackageAssociation =
  openSearchPackageAssociationSchema.defineOperations({
    create: async (params, context) => {
      if (await findAssociation(params)) {
        throw new Error(
          `Refusing to take over the package ${params.PackageID}, which the domain ${params.DomainName} already has. An interrupted deploy can have added it. If it is yours, dissociate it and deploy again.`,
        );
      }
      const client = amazonOpenSearchServiceClient();
      try {
        await client.associatePackage(request(params));
      } catch (error) {
        const known = matchError(error, client.associatePackage);
        // Another package of the domain can still be on its way.
        if (known?.code === "ConflictException" && canWait(context)) {
          throw waiting(
            `the domain ${params.DomainName} to accept the package ${params.PackageID}: ${messageOf(error)}`,
            context,
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async (key, context, params) => {
      const live = await readAssociation(key);
      checkSettled(live, key, context);
      if (live.DomainPackageStatus === "ASSOCIATION_FAILED") {
        throw new Error(
          `${failureOf(live, key)} Dissociate the package in OpenSearch Service, then deploy again.`,
        );
      }
      return {
        DomainName: key.DomainName,
        PackageID: key.PackageID,
        ...observedSettings(SETTINGS, live, params),
        ReferencePath: live.ReferencePath,
      };
    },

    update: async (key, patch, params, _state, context) =>
      keepContext(context, async () => {
        // A call for a version that was removed from config would deploy the
        // newest one.
        if (
          SETTINGS.every(
            (name) => !(name in patch) || params[name] === undefined,
          )
        ) {
          return;
        }
        const live = await readAssociation(key);
        checkSettled(live, key, context);
        if (context?.sentAt === undefined) {
          const client = amazonOpenSearchServiceClient();
          try {
            await client.associatePackage(
              request({
                ...key,
                PrerequisitePackageIDList:
                  params.PrerequisitePackageIDList ??
                  live.PrerequisitePackageIDList,
                AssociationConfiguration: withLive(
                  live.AssociationConfiguration,
                  params.AssociationConfiguration,
                ),
              }),
            );
          } catch (error) {
            const known = matchError(error, client.associatePackage);
            if (known?.code === "ConflictException" && canWait(context)) {
              throw waiting(
                `the domain ${key.DomainName} to accept the package ${key.PackageID}: ${messageOf(error)}`,
                context,
              );
            }
            throw mapToStandardError(error, { known });
          }
          throw waiting(`AWS to update the package ${key.PackageID}`, context, {
            sentAt: Number(context?.waits ?? 0),
          });
        }
        const early = waitsSince(context, "sentAt") <= STALE_READS;
        if (live.DomainPackageStatus === "ASSOCIATION_FAILED") {
          // An earlier attempt can have left this state.
          if (early) {
            throw waiting(
              `AWS to update the package ${key.PackageID}`,
              context,
            );
          }
          throw new Error(failureOf(live, key));
        }
        const { PackageVersion } = params;
        if (
          PackageVersion !== undefined &&
          live.PackageVersion !== PackageVersion
        ) {
          if (early) {
            throw waiting(
              `the version ${PackageVersion} of the package ${key.PackageID}`,
              context,
            );
          }
          throw new Error(
            `The domain ${key.DomainName} has the version ${live.PackageVersion} of the package ${key.PackageID}, because AWS deploys the newest one. Set PackageVersion to it, or import ${PackageVersion} first.`,
          );
        }
      }),

    delete: async (key, _state, context) =>
      keepContext(context, async () => {
        const live = await findAssociation(key);
        if (!live) return;
        const { DomainPackageStatus: status } = live;
        if (status === "ASSOCIATING" && context?.sentAt === undefined) {
          throw waiting(
            `the package ${key.PackageID}, which is ${status}`,
            context,
          );
        }
        if (status !== "DISSOCIATING" && context?.sentAt === undefined) {
          const client = amazonOpenSearchServiceClient();
          try {
            await client.dissociatePackage({
              DomainName: key.DomainName,
              PackageID: key.PackageID,
            });
          } catch (error) {
            const known = matchError(error, client.dissociatePackage);
            if (known?.kind === "not found") return;
            if (known?.kind === "refused") {
              throw new ResourceDeletionRefusedError(
                `AWS refused to remove the package ${key.PackageID} from the domain ${key.DomainName}: ${messageOf(error)} Remove it from the settings of your indexes first, then try again.`,
                { cause: error },
              );
            }
            throw mapToStandardError(error, { known });
          }
          throw waiting(`AWS to remove the package ${key.PackageID}`, context, {
            sentAt: Number(context?.waits ?? 0),
          });
        }
        if (
          status === "DISSOCIATION_FAILED" &&
          waitsSince(context, "sentAt") > STALE_READS
        ) {
          throw new ResourceDeletionRefusedError(
            `${failureOf(live, key)} Remove it from the settings of your indexes first, then try again.`,
          );
        }
        throw waiting(`AWS to remove the package ${key.PackageID}`, context);
      }),

    rejectChange: (previous, desired) => {
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      // Without a version, deploy only stops comparing it.
      for (const name of SETTINGS.slice(1)) {
        const removed = removedSetting(previous[name], desired[name], name);
        if (removed) return removedMessage(removed);
      }
      return undefined;
    },
  });

export type OpenSearchPackageAssociationInstance = InstanceType<
  typeof OpenSearchPackageAssociation
>;

type Key = OpenSearchPackageAssociationKey;
type LiveAssociation = NonNullable<
  ListPackagesForDomainOutput["DomainPackageDetailsList"]
>[number];

const canWait = (context: Context) => Number(context?.waits ?? 0) < 8;

const request = (
  params: Key & OpenSearchPackageAssociationUpdateParams,
): AssociatePackageInput => ({
  DomainName: params.DomainName,
  PackageID: params.PackageID,
  PrerequisitePackageIDList: params.PrerequisitePackageIDList?.length
    ? params.PrerequisitePackageIDList
    : undefined,
  AssociationConfiguration: params.AssociationConfiguration,
});

function checkSettled(live: LiveAssociation, key: Key, context: Context) {
  const { DomainPackageStatus: status } = live;
  if (status === "ASSOCIATING" || status === "DISSOCIATING") {
    throw waiting(`the package ${key.PackageID}, which is ${status}`, context);
  }
}

const failureOf = (
  { ErrorDetails, DomainPackageStatus }: LiveAssociation,
  key: Key,
) =>
  `AWS reports ${DomainPackageStatus} for the package ${key.PackageID} on the domain ${key.DomainName}. ${ErrorDetails?.ErrorType ?? ""} ${ErrorDetails?.ErrorMessage ?? ""}`.trim();

/** Returns undefined when the domain lacks the package, or doesn't exist. */
async function findAssociation({
  DomainName,
  PackageID,
}: Key): Promise<LiveAssociation | undefined> {
  const client = amazonOpenSearchServiceClient();
  try {
    return await findEntry(
      async (NextToken) => {
        const page = await client.listPackagesForDomain({
          DomainName,
          NextToken,
        });
        return { entries: page.DomainPackageDetailsList, next: page.NextToken };
      },
      (entry) => [entry.PackageID],
      [PackageID],
    );
  } catch (error) {
    const known = matchError(error, client.listPackagesForDomain);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function readAssociation(key: Key): Promise<LiveAssociation> {
  const live = await findAssociation(key);
  if (!live) {
    throw new ResourceNotFoundError(
      `The domain ${key.DomainName} doesn't have the package ${key.PackageID}`,
    );
  }
  return live;
}
